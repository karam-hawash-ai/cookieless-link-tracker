// D1 queries. Every write path that creates something is idempotent: called twice with the same
// input it returns the row it made the first time.

import { z } from 'zod';
import { contentBase, nextFree } from '../core/slug.ts';
import { codeCandidates, pickCode } from '../core/codes.ts';
import { buildFinalUrl, hasUtm, normalizeUrl } from '../core/url.ts';

const now = () => new Date().toISOString();

export class InputError extends Error {
  constructor(public code: string, message: string, public validValues?: string[]) {
    super(message);
  }
}

// ---- vocabulary -------------------------------------------------------------------------------

export type VocabKind = 'source' | 'medium' | 'account' | 'placement' | 'content_kind';
export type Vocab = Record<VocabKind, Map<string, string>>;

export async function loadVocab(db: D1Database): Promise<Vocab> {
  const { results } = await db.prepare('SELECT kind, value, label FROM vocab ORDER BY kind, value').all<{ kind: VocabKind; value: string; label: string }>();
  const v: Vocab = { source: new Map(), medium: new Map(), account: new Map(), placement: new Map(), content_kind: new Map() };
  for (const r of results) v[r.kind]?.set(r.value, r.label);
  return v;
}

export function checkVocab(v: Vocab, kind: VocabKind, value: string): void {
  if (!v[kind].has(value)) {
    throw new InputError('invalid_value', `"${value}" is not a known ${kind}.`, [...v[kind].keys()]);
  }
}

// ---- content ----------------------------------------------------------------------------------

export const ContentInput = z.object({
  kind: z.string().min(1).max(40),
  title: z.string().trim().min(1).max(300),
  key: z.string().trim().min(3).max(200).regex(/^[a-z_-]+:[^\s]+$/i, 'key looks like yt:<videoId>, post:2026-10-12-launch, newsletter:42'),
  alias: z.string().trim().min(1).max(40).optional(),
  published_at: z.string().datetime({ offset: true }).optional(),
  platform_urls: z.record(z.string().min(1).max(40), z.string().url().max(500)).optional(),
});
export type ContentInput = z.infer<typeof ContentInput>;

export interface ContentRow {
  id: string; kind: string; title: string; alias: string | null; ext_key: string;
  platform_urls: string; published_at: string | null; created_at: string; updated_at: string; created_by: string;
}

export async function getContent(db: D1Database, ref: string): Promise<ContentRow | null> {
  return db
    .prepare('SELECT * FROM content WHERE id = ?1 OR alias = ?1 OR ext_key = ?1 LIMIT 1')
    .bind(ref)
    .first<ContentRow>();
}

/** Register a piece, or return/update the one already registered under the same key (or alias). */
export async function upsertContent(db: D1Database, v: Vocab, input: ContentInput, by: string): Promise<{ row: ContentRow; created: boolean }> {
  checkVocab(v, 'content_kind', input.kind);

  // The same piece may be known by its key, its alias (e.g. EP12) or its YouTube video id.
  const ytId = input.platform_urls?.youtube ? youtubeId(input.platform_urls.youtube) : null;
  const existing =
    (await db.prepare('SELECT * FROM content WHERE ext_key = ?1').bind(input.key).first<ContentRow>()) ??
    (input.alias ? await db.prepare('SELECT * FROM content WHERE alias = ?1').bind(input.alias).first<ContentRow>() : null) ??
    (ytId ? await db.prepare("SELECT * FROM content WHERE json_extract(platform_urls,'$.youtube_id') = ?1").bind(ytId).first<ContentRow>() : null);

  const urls = { ...(input.platform_urls ?? {}) } as Record<string, string>;
  if (ytId) urls.youtube_id = ytId;

  if (existing) {
    // The id never changes (frozen); title, urls, publish time and a missing alias may.
    const merged = { ...JSON.parse(existing.platform_urls || '{}'), ...urls };
    await db
      .prepare('UPDATE content SET title = ?2, platform_urls = ?3, published_at = COALESCE(?4, published_at), alias = COALESCE(alias, ?5), updated_at = ?6 WHERE id = ?1')
      .bind(existing.id, input.title, JSON.stringify(merged), input.published_at ?? null, input.alias ?? null, now())
      .run();
    return { row: (await getContent(db, existing.id))!, created: false };
  }

  const base = contentBase(input.kind, input.title);
  for (let attempt = 0; attempt < 5; attempt++) {
    const { results } = await db
      // A range, not LIKE: D1 refuses LIKE patterns over ~50 bytes. '-' < '.' in ASCII.
      .prepare("SELECT id FROM content WHERE id = ?1 OR (id >= ?1 || '-' AND id < ?1 || '.')")
      .bind(base)
      .all<{ id: string }>();
    const taken = new Set(results.map((r) => r.id));
    const id = nextFree(base, (x) => taken.has(x));
    const t = now();
    try {
      await db
        .prepare('INSERT INTO content (id, kind, title, alias, ext_key, platform_urls, published_at, created_at, updated_at, created_by) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?8,?9)')
        .bind(id, input.kind, input.title, input.alias ?? null, input.key, JSON.stringify(urls), input.published_at ?? null, t, by)
        .run();
      return { row: (await getContent(db, id))!, created: true };
    } catch (e) {
      // Another session won the race: either it registered this same key (return it) or it took this id (retry).
      const same = await db.prepare('SELECT * FROM content WHERE ext_key = ?1').bind(input.key).first<ContentRow>();
      if (same) return { row: same, created: false };
      if (!String(e).includes('UNIQUE')) throw e;
    }
  }
  throw new Error('could not assign a content id');
}

function youtubeId(url: string): string | null {
  const m = /(?:youtu\.be\/|[?&]v=|\/shorts\/|\/live\/)([A-Za-z0-9_-]{11})/.exec(url);
  return m ? m[1] : null;
}

// ---- destinations -----------------------------------------------------------------------------

export const DestInput = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{2,60}$/),
  short: z.string().regex(/^[a-z0-9]{2,20}$/),
  url: z.string().url().max(500),
  kind: z.string().regex(/^[a-z_]{2,30}$/),
  label: z.string().trim().min(2).max(120),
});
export type DestInput = z.infer<typeof DestInput>;

export interface DestRow { id: string; short: string; url: string; normalized_url: string; kind: string; label: string; active: number }

export async function upsertDestination(db: D1Database, d: DestInput): Promise<{ row: DestRow; created: boolean }> {
  if (hasUtm(d.url)) throw new InputError('invalid_value', 'A destination must not carry utm_ parameters; the link adds them.');
  const normalized = normalizeUrl(d.url);
  const same = await db.prepare('SELECT * FROM destinations WHERE normalized_url = ?1').bind(normalized).first<DestRow>();
  if (same) return { row: same, created: false };
  const byId = await db.prepare('SELECT * FROM destinations WHERE id = ?1').bind(d.id).first<DestRow>();
  if (byId) throw new InputError('conflict', `Destination id ${d.id} already points at ${byId.url}.`);
  await db
    .prepare('INSERT INTO destinations (id, short, url, normalized_url, kind, label, active, created_at) VALUES (?1,?2,?3,?4,?5,?6,1,?7)')
    .bind(d.id, d.short, d.url, normalized, d.kind, d.label, now())
    .run();
  return { row: (await db.prepare('SELECT * FROM destinations WHERE id = ?1').bind(d.id).first<DestRow>())!, created: true };
}

/** Your own YouTube video ids: every registered piece with key yt:<id> or a youtube_id on its platform urls. */
export async function ownVideoIds(db: D1Database): Promise<Set<string>> {
  const rows = (await db.prepare("SELECT ext_key, json_extract(platform_urls,'$.youtube_id') AS yid FROM content WHERE ext_key LIKE 'yt:%' OR json_extract(platform_urls,'$.youtube_id') IS NOT NULL")
    .all<{ ext_key: string; yid: string | null }>()).results;
  const out = new Set<string>();
  for (const r of rows) {
    if (r.yid) out.add(String(r.yid));
    const m = /^yt:([A-Za-z0-9_-]{11})$/.exec(r.ext_key);
    if (m) out.add(m[1]);
  }
  return out;
}

export async function listDestinations(db: D1Database): Promise<DestRow[]> {
  return (await db.prepare('SELECT * FROM destinations WHERE active = 1 ORDER BY kind, id').all<DestRow>()).results;
}

// ---- links ------------------------------------------------------------------------------------

export const MintInput = z.object({
  content: z.string().min(1).max(200),
  destination: z.string().regex(/^[A-Za-z0-9_-]{2,60}$/),
  source: z.string().min(1).max(30),
  medium: z.string().min(1).max(30),
  account: z.string().min(1).max(30).default('main'),
  placement: z.string().min(1).max(30),
  mode: z.enum(['short', 'direct']).default('short'),
});
export type MintInput = z.input<typeof MintInput>;

export interface LinkRow {
  code: string; mode: string; content_id: string; destination_id: string; source: string; medium: string;
  account: string; placement: string; final_url: string; status: string; created_at: string; created_by: string;
}

export function shortUrl(origin: string, code: string): string {
  return `${origin.replace(/\/+$/, '')}/${code}`;
}

export function present(origin: string, l: LinkRow) {
  return { ...l, url: l.mode === 'short' ? shortUrl(origin, l.code) : l.final_url, short_url: l.mode === 'short' ? shortUrl(origin, l.code) : null };
}

export async function mintLink(db: D1Database, v: Vocab, raw: MintInput, by: string): Promise<{ row: LinkRow; created: boolean }> {
  const input = MintInput.parse(raw);
  checkVocab(v, 'source', input.source);
  checkVocab(v, 'medium', input.medium);
  checkVocab(v, 'account', input.account);
  checkVocab(v, 'placement', input.placement);
  const content = await getContent(db, input.content);
  if (!content) throw new InputError('not_found', `No content "${input.content}". Register it with content_upsert first.`);
  const dest = await db.prepare('SELECT * FROM destinations WHERE id = ?1 AND active = 1').bind(input.destination).first<DestRow>();
  if (!dest) {
    const all = await listDestinations(db);
    throw new InputError('invalid_value', `No active destination "${input.destination}".`, all.map((d) => d.id));
  }

  const tupleSql =
    'SELECT * FROM links WHERE content_id=?1 AND destination_id=?2 AND source=?3 AND medium=?4 AND account=?5 AND placement=?6 AND mode=?7';
  const tuple = [content.id, dest.id, input.source, input.medium, input.account, input.placement, input.mode] as const;
  const existing = await db.prepare(tupleSql).bind(...tuple).first<LinkRow>();
  if (existing) return { row: existing, created: false };

  const candidates = codeCandidates(content.id, dest.short, input.source, input.placement, input.mode);
  for (let attempt = 0; attempt < 5; attempt++) {
    const { results } = await db
      .prepare("SELECT code FROM links WHERE code = ?1 OR (code >= ?1 || '-' AND code < ?1 || '.')")
      .bind(candidates[0])
      .all<{ code: string }>();
    const taken = new Set(results.map((r) => r.code));
    const code = pickCode(candidates, (c) => taken.has(c));
    const finalUrl = buildFinalUrl(dest.url, {
      source: input.source,
      medium: input.medium,
      campaign: content.id,
      content: input.placement,
      id: code,
    });
    try {
      await db
        .prepare('INSERT INTO links (code, mode, content_id, destination_id, source, medium, account, placement, final_url, status, created_at, created_by) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,\'active\',?10,?11)')
        .bind(code, input.mode, content.id, dest.id, input.source, input.medium, input.account, input.placement, finalUrl, now(), by)
        .run();
      return { row: (await db.prepare('SELECT * FROM links WHERE code = ?1').bind(code).first<LinkRow>())!, created: true };
    } catch (e) {
      // A parallel mint of the same tuple wins → return its row. A code collision → pick again.
      const same = await db.prepare(tupleSql).bind(...tuple).first<LinkRow>();
      if (same) return { row: same, created: false };
      if (!String(e).includes('UNIQUE')) throw e;
    }
  }
  throw new Error('could not assign a link code');
}

export async function getLink(db: D1Database, code: string): Promise<LinkRow | null> {
  return db.prepare('SELECT * FROM links WHERE code = ?1').bind(code).first<LinkRow>();
}

export async function listLinks(db: D1Database, filter: { content?: string; destination?: string }): Promise<LinkRow[]> {
  if (filter.content) {
    const c = await getContent(db, filter.content);
    if (!c) return [];
    return (await db.prepare('SELECT * FROM links WHERE content_id = ?1 ORDER BY created_at').bind(c.id).all<LinkRow>()).results;
  }
  if (filter.destination) {
    return (await db.prepare('SELECT * FROM links WHERE destination_id = ?1 ORDER BY created_at').bind(filter.destination).all<LinkRow>()).results;
  }
  return (await db.prepare('SELECT * FROM links ORDER BY created_at DESC LIMIT 500').all<LinkRow>()).results;
}

export async function retireLink(db: D1Database, code: string): Promise<LinkRow | null> {
  await db.prepare("UPDATE links SET status = 'retired' WHERE code = ?1").bind(code).run();
  return getLink(db, code);
}

// ---- clicks and audit -------------------------------------------------------------------------

export interface ClickRow {
  ts: string; code: string; known: number; is_bot: number; country: string | null; device: string;
  os: string; browser: string; referrer_host: string | null; uniq_hash: string | null;
  /** Why it is not a person (core/track.ts BotReason), null when it counts. */
  bot_reason: string | null;
}

export async function insertClick(db: D1Database, c: ClickRow): Promise<void> {
  await db
    .prepare('INSERT INTO clicks (ts, code, known, is_bot, country, device, os, browser, referrer_host, uniq_hash, bot_reason) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)')
    .bind(c.ts, c.code, c.known, c.is_bot, c.country, c.device, c.os, c.browser, c.referrer_host, c.uniq_hash, c.bot_reason)
    .run();
}

export async function audit(db: D1Database, principal: string, action: string, detail: string): Promise<void> {
  await db.prepare('INSERT INTO audit (ts, principal, action, detail) VALUES (?1,?2,?3,?4)').bind(now(), principal, action, detail.slice(0, 500)).run();
}
