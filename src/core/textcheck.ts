// Finds owned links in copy that were not minted, and minted links that belong to another piece.

import { findUrls, isOwned, shortCode } from './url.ts';
import type { LinkRow } from '../db/repo.ts';

export interface TextIssue { kind: 'untracked' | 'unknown_code' | 'other_content' | 'retired'; raw: string; index: number; detail: string }

export async function checkText(
  text: string,
  origin: string,
  lookup: (code: string) => Promise<LinkRow | null>,
  expectContent?: string,
): Promise<{ ok: boolean; issues: TextIssue[]; links: string[] }> {
  const issues: TextIssue[] = [];
  const links: string[] = [];
  for (const f of findUrls(text)) {
    const code = shortCode(f.url, origin);
    if (code) {
      const l = await lookup(code);
      if (!l) issues.push({ kind: 'unknown_code', raw: f.raw, index: f.index, detail: `go link "${code}" does not exist` });
      else {
        links.push(code);
        if (l.status !== 'active') issues.push({ kind: 'retired', raw: f.raw, index: f.index, detail: `"${code}" is retired` });
        if (expectContent && l.content_id !== expectContent)
          issues.push({ kind: 'other_content', raw: f.raw, index: f.index, detail: `"${code}" belongs to ${l.content_id}, not ${expectContent}` });
      }
      continue;
    }
    if (!isOwned(f.url)) continue;
    // A direct link is fine when it carries a known utm_id.
    const id = new URL(f.url).searchParams.get('utm_id');
    if (id) {
      const l = await lookup(id.toLowerCase());
      if (l) {
        links.push(l.code);
        if (expectContent && l.content_id !== expectContent)
          issues.push({ kind: 'other_content', raw: f.raw, index: f.index, detail: `utm_id ${id} belongs to ${l.content_id}` });
        continue;
      }
    }
    issues.push({ kind: 'untracked', raw: f.raw, index: f.index, detail: 'owned link that was not minted; use link_mint' });
  }
  return { ok: issues.length === 0, issues, links };
}
