#!/usr/bin/env node
// End-to-end checks against a running tracker (local `wrangler dev` or your deployed Worker).
//
//   LINK_TRACKER_URL=https://go.example.com \
//   LINK_TRACKER_WRITE_TOKEN=... LINK_TRACKER_READ_TOKEN=... node scripts/smoke.mjs
//
// It registers one content piece ("Link tracker smoke test", id product-link-tracker-smoke-test) and one
// destination (smoke_test -> FALLBACK_URL's site), mints a link and clicks it. Clicks on that link are
// excluded from every count, so running it against production is safe and changes no statistics.
// `scripts/local-smoke.mjs` runs it against a throwaway local Worker with extra checks (LOCAL=1).

import path from 'node:path';
import { fileURLToPath } from 'node:url';

export async function runSmoke({ base, write, read, origin, local = false, log = console.log }) {
  base = base.replace(/\/+$/, '');
  // The PUBLIC_ORIGIN short links are written with (differs from `base` when testing locally).
  origin = (origin ?? base).replace(/\/+$/, '');
  let failed = 0;
  const check = (name, cond, extra = '') => {
    log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`);
    if (!cond) failed++;
  };
  const W = { Authorization: `Bearer ${write}`, 'Content-Type': 'application/json', 'X-Link-Client': 'smoke' };
  const R = { Authorization: `Bearer ${read}`, 'Content-Type': 'application/json' };
  const post = (path, body, headers) => fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) });
  const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';

  const hz = await fetch(`${base}/healthz`).then((r) => r.json()).catch(() => null);
  check('healthz answers', hz?.ok === true);
  check('no token -> 401', (await post('/api/links/mint', {}, { 'Content-Type': 'application/json' })).status === 401);
  check('read token cannot write -> 403', (await post('/api/content', {}, R)).status === 403);
  check('MCP without token -> 401', (await fetch(`${base}/mcp`, { method: 'POST' })).status === 401);

  const vocab = await (await fetch(`${base}/api/vocab`, { headers: R })).json();
  check('vocab readable with read token', vocab.ok && Object.keys(vocab.data.source ?? {}).includes('website'));
  const fallback = new URL((await fetch(`${base}/`, { redirect: 'manual' })).headers.get('location') ?? 'https://example.com/');

  const c = await (await post('/api/content', { kind: 'product', title: 'Link tracker smoke test', key: 'test:smoke' }, W)).json();
  check('content registered', c.ok && c.data.id === 'product-link-tracker-smoke-test', c.data?.id);
  const dest = await (await post('/api/destinations', { id: 'smoke_test', short: 'smoke', url: `${fallback.origin}/smoke-test`, kind: 'test', label: 'Smoke test target' }, W)).json();
  check('destination registered', dest.ok, dest.data?.url);

  const mint = { content: 'test:smoke', destination: 'smoke_test', source: 'website', medium: 'post', placement: 'link' };
  const [a, b] = await Promise.all([post('/api/links/mint', mint, W).then((r) => r.json()), post('/api/links/mint', mint, W).then((r) => r.json())]);
  check('parallel mint -> one code', a.ok && b.ok && a.data.code === b.data.code, a.data?.code);
  const bad = await (await post('/api/links/mint', { ...mint, source: 'Youtube' }, W)).json();
  check('unknown source refused with valid values', bad.error?.code === 'invalid_value' && bad.error.valid_values?.includes('youtube'));

  const red = await fetch(`${base}/${a.data.code}`, { redirect: 'manual', headers: { 'User-Agent': PHONE } });
  const loc = red.headers.get('location') ?? '';
  check('redirect 302 carries the five UTM params', red.status === 302 && loc.includes(`utm_id=${a.data.code}`) && loc.includes('utm_source=website') && loc.includes('utm_campaign=product-link-tracker-smoke-test'), loc);
  check('no cookie set on redirect', !red.headers.get('set-cookie'));
  const bot = await fetch(`${base}/${a.data.code}`, { redirect: 'manual', headers: { 'User-Agent': 'Slackbot-LinkExpanding 1.0' } });
  check('bot still redirected', bot.status === 302);
  const unk = await fetch(`${base}/no-such-code-smoke`, { redirect: 'manual' });
  check('unknown code -> fallback with unknown_code tag', unk.status === 302 && (unk.headers.get('location') ?? '').includes('unknown_code'));

  const tc = await (await post('/api/text/check', { text: `Get it here: ${origin}/no-such-code-smoke`, content: 'test:smoke' }, R)).json();
  check('text check flags an unknown short link', tc.data?.ok === false && tc.data.issues[0].kind === 'unknown_code');

  // MCP: initialize, list tools, call one (stateless JSON responses).
  const rpc = (id, method, params) => fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { ...W, Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  }).then((r) => r.json());
  const init = await rpc(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } });
  check('MCP initialize', init.result?.serverInfo?.name === 'links');
  const tools = await rpc(2, 'tools/list', {});
  const names = (tools.result?.tools ?? []).map((t) => t.name);
  check('MCP lists 11 tools', names.length === 11 && names.includes('link_mint') && names.includes('text_tag'), names.join(','));
  const viaMcp = await rpc(3, 'tools/call', { name: 'link_mint', arguments: mint });
  const mcpBody = JSON.parse(viaMcp.result?.content?.[0]?.text ?? '{}');
  check('MCP link_mint returns the same link as REST', mcpBody.data?.code === a.data.code);

  if (local) {
    // Owned-link tagging (needs OWNED_HOSTS=example.com, which local-smoke sets).
    const copy = 'Book a call at example.com/call and read https://docs.example.org/guide.';
    const tag = await (await post('/api/text/tag', { text: copy, content: 'test:smoke', source: 'newsletter', medium: 'email', placement: 'body' }, W)).json();
    check('text_tag mints owned links and leaves third-party ones', tag.ok && tag.data.replacements.length === 1 && tag.data.text.includes(`${origin}/product-link-tracker-smoke-test-call`) && tag.data.text.includes('https://docs.example.org/guide'), tag.data?.text);
    const ok2 = await (await post('/api/text/check', { text: tag.data.text, content: 'test:smoke' }, R)).json();
    check('text_check passes the tagged copy', ok2.data?.ok === true, JSON.stringify(ok2.data?.issues));

    // A counted click on a non-smoke link shows up in the summary (clicks are written after the redirect).
    await post('/api/content', { kind: 'blog_post', title: 'Hello world', key: 'post:hello' }, W);
    const real = await (await post('/api/links/mint', { content: 'post:hello', destination: 'smoke_test', source: 'newsletter', medium: 'email', placement: 'body' }, W)).json();
    await fetch(`${base}/${real.data.code}`, { redirect: 'manual', headers: { 'User-Agent': PHONE } });
    await fetch(`${base}/${real.data.code}`, { redirect: 'manual', headers: { 'User-Agent': 'Slackbot-LinkExpanding 1.0' } });
    await new Promise((r) => setTimeout(r, 1500));
    const sum = await (await fetch(`${base}/api/summary?days=2`, { headers: R })).json();
    const row = (sum.data?.per_link ?? []).find((r) => r.code === real.data.code);
    check('summary counts the human click, not the bot', row?.clicks === 1 && row?.uniques === 1, JSON.stringify(row));
    check('summary leaves the smoke link out', !(sum.data?.per_link ?? []).some((r) => r.code === a.data.code));
    const m = await (await fetch(`${base}/api/maintenance`, { headers: R })).json();
    check('maintenance status readable, no salt exposed', m.ok && !JSON.stringify(m.data).includes('"salt"'));
  }

  log(failed ? `\n${failed} failed` : '\nall passed');
  return failed;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const base = process.env.LINK_TRACKER_URL;
  const write = process.env.LINK_TRACKER_WRITE_TOKEN;
  const read = process.env.LINK_TRACKER_READ_TOKEN;
  if (!base || !write || !read) {
    console.error('Set LINK_TRACKER_URL, LINK_TRACKER_WRITE_TOKEN and LINK_TRACKER_READ_TOKEN.');
    process.exit(2);
  }
  const failed = await runSmoke({ base, write, read });
  process.exit(failed ? 1 : 0);
}
