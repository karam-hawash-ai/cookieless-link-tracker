// Rewrites every owned link in a block of copy into its minted link, for one surface
// (content + source + medium + account + placement). Third-party links are left exactly as written.

import { findUrls, shortCode } from './url.ts';
import { resolveDestination } from './resolve.ts';
import {
  InputError, getLink, listDestinations, mintLink, ownVideoIds, present, upsertDestination, type Vocab,
} from '../db/repo.ts';

export interface TagInput {
  text: string;
  content: string;
  source: string;
  medium: string;
  account?: string;
  placement: string;
  mode?: 'short' | 'direct';
}

export interface TagResult {
  text: string;
  changed: boolean;
  replacements: { from: string; to: string; code: string; destination: string; created: boolean }[];
  skipped: { raw: string; reason: string }[];
  destinations_created: string[];
}

export async function tagText(db: D1Database, v: Vocab, origin: string, input: TagInput, by: string): Promise<TagResult> {
  if (input.text.length > 200_000) throw new InputError('too_large', 'text over 200k characters');
  let dests = await listDestinations(db);
  const own = await ownVideoIds(db);
  const found = findUrls(input.text);
  const replacements: TagResult['replacements'] = [];
  const skipped: TagResult['skipped'] = [];
  const created: string[] = [];
  const edits: { index: number; length: number; to: string }[] = [];

  for (const f of found) {
    const code = shortCode(f.url, origin);
    if (code) {
      const l = await getLink(db, code);
      if (!l) skipped.push({ raw: f.raw, reason: `unknown go code "${code}"` });
      continue; // already minted; text_check reports a link belonging to other content
    }
    const r = resolveDestination(f.url, dests, own);
    if (r.kind === 'skip') {
      if (r.reason !== 'third-party link') skipped.push({ raw: f.raw, reason: r.reason });
      continue;
    }
    let destId = r.kind === 'existing' ? r.id : r.dest.id;
    if (r.kind === 'create') {
      const d = await upsertDestination(db, r.dest);
      destId = d.row.id;
      if (d.created) {
        created.push(d.row.id);
        dests = await listDestinations(db);
      }
    }
    const m = await mintLink(db, v, {
      content: input.content, destination: destId, source: input.source, medium: input.medium,
      account: input.account ?? 'main', placement: input.placement, mode: input.mode ?? 'short',
    }, by);
    const p = present(origin, m.row);
    edits.push({ index: f.index, length: f.raw.length, to: p.url });
    replacements.push({ from: f.raw, to: p.url, code: m.row.code, destination: destId, created: m.created });
  }

  let text = input.text;
  for (const e of edits.sort((a, b) => b.index - a.index)) {
    text = text.slice(0, e.index) + e.to + text.slice(e.index + e.length);
  }
  return { text, changed: text !== input.text, replacements, skipped, destinations_created: created };
}
