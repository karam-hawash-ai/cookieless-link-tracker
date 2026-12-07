// Link tracker Worker. Public surface: the redirect only. Everything else asks src/auth.ts.

import { ZodError } from 'zod';
import type { Env } from './env.ts';
import { can, principalFromRequest, type Principal, type Scope } from './auth.ts';
import {
  ContentInput, DestInput, InputError, MintInput, audit, getContent, getLink, listDestinations, listLinks,
  loadVocab, mintLink, present, retireLink, upsertContent, upsertDestination, type LinkRow,
} from './db/repo.ts';
import { recordClick } from './core/track.ts';
import { checkText } from './core/textcheck.ts';
import { tagText } from './core/tag.ts';
import { summary } from './db/summary.ts';
import { maintenanceStatus, runMaintenance } from './db/retention.ts';
import { runHealth } from './core/health.ts';

const CODE_RE = /^[a-z0-9-]{1,120}$/;

// Codes never change their target, so a short in-isolate cache is safe and saves D1 reads.
const linkCache = new Map<string, { at: number; link: LinkRow | null }>();
async function cachedLink(env: Env, code: string): Promise<LinkRow | null> {
  const hit = linkCache.get(code);
  if (hit && Date.now() - hit.at < 60_000) return hit.link;
  const link = await getLink(env.DB, code);
  if (linkCache.size > 5000) linkCache.clear();
  linkCache.set(code, { at: Date.now(), link });
  return link;
}

function json(data: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra },
  });
}
const ok = (data: unknown, meta: Record<string, unknown> = {}) => json({ ok: true, data, meta: { as_of: new Date().toISOString(), ...meta } });
const fail = (status: number, code: string, message: string, extra: Record<string, unknown> = {}) =>
  json({ ok: false, error: { code, message, ...extra } }, status);

function require(p: Principal, scope: Scope): Response | null {
  if (can(p, scope)) return null;
  return p.kind === 'public'
    ? fail(401, 'unauthorized', 'A bearer token is required.', {})
    : fail(403, 'forbidden', `This token cannot ${scope}.`);
}

async function body(req: Request): Promise<unknown> {
  const len = Number(req.headers.get('Content-Length') ?? '0');
  if (len > 256_000) throw new InputError('too_large', 'Body over 256 KB.');
  const text = await req.text();
  if (text.length > 256_000) throw new InputError('too_large', 'Body over 256 KB.');
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new InputError('invalid_json', 'Body is not JSON.');
  }
}

let unknownWindow = { start: 0, n: 0 };
function unknownBudget(): boolean {
  const now = Date.now();
  if (now - unknownWindow.start > 3_600_000) unknownWindow = { start: now, n: 0 };
  return ++unknownWindow.n <= 100;
}

async function redirect(req: Request, env: Env, ctx: ExecutionContext, code: string): Promise<Response> {
  const link = CODE_RE.test(code) ? await cachedLink(env, code) : null;
  const target = link
    ? link.final_url
    : `${env.FALLBACK_URL}?utm_source=go&utm_medium=redirect&utm_content=unknown_code`;
  // Count GETs only. HEAD is what link checkers and preview fetchers send. Unknown codes are logged
  // (typos show up on the dashboard) but capped per isolate, so random-code floods cannot burn the
  // free D1 write quota.
  // Scanners probe every new domain (/.env, /wp-admin, /server-status). Every real code has a hyphen
  // (<content>-<destination>), so anything else is noise and never reaches the database.
  const plausible = CODE_RE.test(code) && code.includes('-');
  if (req.method === 'GET' && (link || (plausible && unknownBudget()))) {
    ctx.waitUntil(recordClick(env, req, code, link).catch((e) => console.error('click', String(e))));
  }
  return new Response(null, {
    status: 302,
    headers: {
      Location: target,
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'no-referrer-when-downgrade',
      'X-Robots-Tag': 'noindex',
    },
  });
}

async function api(req: Request, env: Env, path: string, url: URL): Promise<Response> {
  const p = principalFromRequest(req, env);
  const m = req.method;

  if (path === '/api/vocab' && m === 'GET') {
    const denied = require(p, 'read');
    if (denied) return denied;
    const v = await loadVocab(env.DB);
    return ok({
      ...Object.fromEntries(Object.entries(v).map(([k, map]) => [k, Object.fromEntries(map)])),
      destinations: (await listDestinations(env.DB)).map((d) => ({ id: d.id, short: d.short, url: d.url, kind: d.kind, label: d.label })),
    });
  }

  if (path === '/api/content' && m === 'POST') {
    const denied = require(p, 'write');
    if (denied) return denied;
    const input = ContentInput.parse(await body(req));
    const r = await upsertContent(env.DB, await loadVocab(env.DB), input, p.id);
    await audit(env.DB, p.id, r.created ? 'content.create' : 'content.update', `${r.row.id} ${input.key}`);
    return ok(r.row, { created: r.created });
  }

  const contentGet = /^\/api\/content\/([^/]{1,200})$/.exec(path);
  if (contentGet && m === 'GET') {
    const denied = require(p, 'read');
    if (denied) return denied;
    const c = await getContent(env.DB, decodeURIComponent(contentGet[1]));
    if (!c) return fail(404, 'not_found', 'No such content.');
    const links = (await listLinks(env.DB, { content: c.id })).map((l) => present(env.PUBLIC_ORIGIN, l));
    return ok({ ...c, platform_urls: JSON.parse(c.platform_urls || '{}'), links });
  }

  if (path === '/api/destinations' && m === 'POST') {
    const denied = require(p, 'write');
    if (denied) return denied;
    const r = await upsertDestination(env.DB, DestInput.parse(await body(req)));
    if (r.created) await audit(env.DB, p.id, 'destination.create', `${r.row.id} ${r.row.url}`);
    return ok(r.row, { created: r.created });
  }

  if (path === '/api/links/mint' && m === 'POST') {
    const denied = require(p, 'write');
    if (denied) return denied;
    const r = await mintLink(env.DB, await loadVocab(env.DB), (await body(req)) as never, p.id);
    if (r.created) await audit(env.DB, p.id, 'link.mint', r.row.code);
    return ok(present(env.PUBLIC_ORIGIN, r.row), { created: r.created });
  }

  if (path === '/api/links' && m === 'GET') {
    const denied = require(p, 'read');
    if (denied) return denied;
    const rows = await listLinks(env.DB, {
      content: url.searchParams.get('content') ?? undefined,
      destination: url.searchParams.get('destination') ?? undefined,
    });
    return ok(rows.map((l) => present(env.PUBLIC_ORIGIN, l)), { count: rows.length });
  }

  const linkGet = /^\/api\/links\/([a-z0-9-]{1,120})$/.exec(path);
  if (linkGet && m === 'GET') {
    const denied = require(p, 'read');
    if (denied) return denied;
    const l = await getLink(env.DB, linkGet[1]);
    return l ? ok(present(env.PUBLIC_ORIGIN, l)) : fail(404, 'not_found', 'No such link.');
  }

  const linkRetire = /^\/api\/links\/([a-z0-9-]{1,120})\/retire$/.exec(path);
  if (linkRetire && m === 'POST') {
    const denied = require(p, 'write');
    if (denied) return denied;
    const l = await retireLink(env.DB, linkRetire[1]);
    if (!l) return fail(404, 'not_found', 'No such link.');
    linkCache.delete(l.code);
    await audit(env.DB, p.id, 'link.retire', l.code);
    return ok(present(env.PUBLIC_ORIGIN, l));
  }

  if (path === '/api/text/check' && m === 'POST') {
    const denied = require(p, 'read');
    if (denied) return denied;
    const b = (await body(req)) as { text?: unknown; content?: unknown };
    if (typeof b.text !== 'string' || b.text.length > 200_000) throw new InputError('invalid_value', 'text must be a string under 200k characters.');
    let expect: string | undefined;
    if (typeof b.content === 'string' && b.content) {
      const c = await getContent(env.DB, b.content);
      if (!c) return fail(404, 'not_found', `No content "${b.content}".`);
      expect = c.id;
    }
    return ok(await checkText(b.text, env.PUBLIC_ORIGIN, (code) => getLink(env.DB, code), expect));
  }

  if (path === '/api/text/tag' && m === 'POST') {
    const denied = require(p, 'write');
    if (denied) return denied;
    const b = (await body(req)) as Record<string, unknown>;
    const str = (k: string, max = 200) => {
      const v = b[k];
      if (typeof v !== 'string' || !v || v.length > max) throw new InputError('invalid_value', `${k} is required (string, max ${max}).`);
      return v;
    };
    const r = await tagText(env.DB, await loadVocab(env.DB), env.PUBLIC_ORIGIN, {
      text: typeof b.text === 'string' ? b.text : str('text'),
      content: str('content'), source: str('source', 30), medium: str('medium', 30), placement: str('placement', 30),
      account: typeof b.account === 'string' ? b.account : undefined,
      mode: b.mode === 'direct' ? 'direct' : 'short',
    }, p.id);
    if (r.replacements.some((x) => x.created) || r.destinations_created.length) await audit(env.DB, p.id, 'text.tag', `${b.content} ${b.source}/${b.placement}: ${r.replacements.length} links`);
    return ok(r);
  }

  if (path === '/api/summary' && m === 'GET') {
    const denied = require(p, 'read');
    if (denied) return denied;
    // Up to ~11 years: past the 24-month retention the permanent daily roll-up fills in (db/summary.ts).
    const days = Math.min(4000, Math.max(1, Number(url.searchParams.get('days') ?? '90') || 90));
    return ok(await summary(env.DB, days));
  }

  // Retention and spent-salt cleanup (db/retention.ts). Authorization: `read`, like /api/health/run:
  // it takes no input and can only apply the fixed policy (delete salts of past days; roll up and delete
  // clicks older than 24 months), so a reader may trigger it. It is idempotent.
  if (path === '/api/maintenance' && m === 'GET') {
    const denied = require(p, 'read');
    if (denied) return denied;
    return ok(await maintenanceStatus(env.DB));
  }
  if (path === '/api/maintenance/run' && m === 'POST') {
    const denied = require(p, 'read');
    if (denied) return denied;
    return ok(await runMaintenance(env.DB, new Date(), { force: true }));
  }

  if (path === '/api/health/run' && m === 'POST') {
    const denied = require(p, 'read');
    if (denied) return denied;
    return ok(await runHealth(env.DB));
  }

  return fail(404, 'not_found', 'No such route.');
}

export const app = {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    try {
      if (path === '/') return Response.redirect(env.FALLBACK_URL, 302);
      if (path === '/healthz') return ok({ service: 'link-tracker' });
      if (path === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n', { headers: { 'Content-Type': 'text/plain' } });
      if (path === '/favicon.ico') return new Response(null, { status: 204 });
      if (path.startsWith('/api/')) return await api(req, env, path, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') return fail(405, 'method_not_allowed', 'GET only.');
      return await redirect(req, env, ctx, decodeURIComponent(path.slice(1)).toLowerCase());
    } catch (e) {
      if (e instanceof ZodError) return fail(400, 'invalid_input', 'Input failed validation.', { issues: e.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
      if (e instanceof InputError) {
        const status = e.code === 'not_found' ? 404 : e.code === 'conflict' ? 409 : e.code === 'too_large' ? 413 : 400;
        return fail(status, e.code, e.message, e.validValues ? { valid_values: e.validValues } : {});
      }
      console.error('unhandled', String(e));
      return fail(500, 'internal', 'Something went wrong.');
    }
  },
};
