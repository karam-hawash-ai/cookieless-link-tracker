#!/usr/bin/env node
// Runs the whole tracker locally with no Cloudflare account: applies the migrations to a throwaway local
// D1, starts `wrangler dev --local` with test settings and random tokens, runs scripts/smoke.mjs against
// it (with the local-only checks), then stops the Worker and deletes the throwaway state.

import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSmoke } from './smoke.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, '.wrangler', 'smoke-state');
const PORT = Number(process.env.SMOKE_PORT ?? 8799);
const BASE = `http://127.0.0.1:${PORT}`;
const ORIGIN = 'https://go.example.com';
const WRANGLER = path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const write = randomBytes(24).toString('hex');
const read = randomBytes(24).toString('hex');

rmSync(STATE, { recursive: true, force: true });
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' };

console.log('applying migrations to a throwaway local D1 ...');
const mig = spawnSync(process.execPath, [WRANGLER, 'd1', 'migrations', 'apply', 'DB', '--local', '--persist-to', STATE], { cwd: ROOT, env, encoding: 'utf8' });
if (mig.status !== 0) {
  console.error(mig.stdout, mig.stderr);
  process.exit(1);
}

const vars = {
  // A real-looking origin so copy checks can find short links (the Worker does not care which host it is called on).
  PUBLIC_ORIGIN: ORIGIN,
  FALLBACK_URL: 'https://example.com/',
  OWNED_HOSTS: 'example.com',
  SITE_HOSTS: 'example.com',
  WRITE_TOKEN: write,
  READ_TOKEN: read,
};
const args = [WRANGLER, 'dev', '--local', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', STATE, '--test-scheduled', '--show-interactive-dev-session=false'];
for (const [k, v] of Object.entries(vars)) args.push('--var', `${k}:${v}`);
console.log(`starting wrangler dev on ${BASE} ...`);
const dev = spawn(process.execPath, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
let devLog = '';
dev.stdout.on('data', (d) => (devLog += d));
dev.stderr.on('data', (d) => (devLog += d));

const stop = () => {
  try { dev.kill('SIGTERM'); } catch { /* gone */ }
};
process.on('exit', stop);

let up = false;
for (let i = 0; i < 60 && !up; i++) {
  await new Promise((r) => setTimeout(r, 1000));
  up = await fetch(`${BASE}/healthz`).then((r) => r.ok).catch(() => false);
}
if (!up) {
  console.error('wrangler dev did not come up in 60 s. Its output:\n' + devLog.slice(-4000));
  stop();
  process.exit(1);
}

let failed = 1;
try {
  failed = await runSmoke({ base: BASE, origin: ORIGIN, write, read, local: true });
  // The cron handler runs maintenance; wrangler exposes it on /__scheduled with --test-scheduled.
  const cron = await fetch(`${BASE}/__scheduled?cron=17+3+*+*+*`).then((r) => r.status).catch(() => 0);
  console.log(`${cron === 200 ? 'PASS' : 'FAIL'}  scheduled (cron) handler runs`);
  if (cron !== 200) failed++;
} finally {
  stop();
  await new Promise((r) => setTimeout(r, 500));
  rmSync(STATE, { recursive: true, force: true });
}
console.log(failed ? `RESULT: FAIL (${failed})` : 'RESULT: PASS');
process.exit(failed ? 1 : 0);
