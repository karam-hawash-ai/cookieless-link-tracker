// Which destination does a raw link in copy mean? An exact or same-page match wins. An owned page with
// no destination yet gets one proposed (so tagging copy never stalls on a missing row). A YouTube link
// means its own video id, and only videos you registered as content are yours. Third-party links are
// never touched.

import { slugify } from './slug.ts';
import { isOwned, normalizeUrl } from './url.ts';

export interface DestLite { id: string; short: string; url: string; normalized_url: string; kind: string }
export interface NewDest { id: string; short: string; url: string; kind: string; label: string }
export type Resolution =
  | { kind: 'existing'; id: string }
  | { kind: 'create'; dest: NewDest }
  | { kind: 'skip'; reason: string };

const YT_ID = /(?:youtu\.be\/|[?&]v=|\/shorts\/|\/live\/)([A-Za-z0-9_-]{11})/;

export function youtubeVideoId(url: string): string | null {
  try {
    const u = new URL(url);
    if (!/(^|\.)youtube\.com$|^youtu\.be$/i.test(u.hostname)) return null;
  } catch {
    return null;
  }
  const m = YT_ID.exec(url);
  return m ? m[1] : null;
}

/**
 * ownVideos: the YouTube video ids that are yours (registered content with key yt:<id>, or a youtube_id in
 * its platform urls). A YouTube link resolves only to a destination for that same video id; a video that is
 * not yours is left as written and reported, so it is never credited to one of yours.
 */
export function resolveDestination(raw: string, dests: DestLite[], ownVideos: ReadonlySet<string> = new Set()): Resolution {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { kind: 'skip', reason: 'not a URL' };
  }

  let norm: string;
  try {
    norm = normalizeUrl(raw);
  } catch {
    return { kind: 'skip', reason: 'not an http(s) URL' };
  }

  // A YouTube video is its id: watch?v=, youtu.be, shorts and live links (with any timestamp) are the same
  // video, and a different id is a different video.
  const vid = youtubeVideoId(raw);
  if (vid) {
    const exact = dests.find((d) => d.normalized_url === norm);
    if (exact) return { kind: 'existing', id: exact.id };
    const mine = dests.filter((d) => youtubeVideoId(d.url) === vid);
    const same = mine.find((d) => !/[?&#]t=/.test(d.url)) ?? mine[0];
    if (same) return { kind: 'existing', id: same.id };
    if (!ownVideos.has(vid)) {
      return { kind: 'skip', reason: `YouTube video ${vid} is not registered as yours (content_upsert with key yt:${vid} if it is); left as written` };
    }
    return {
      kind: 'create',
      dest: { id: `yt_${vid}`, short: 'watch', url: `https://www.youtube.com/watch?v=${vid}`, kind: 'youtube_video', label: `YouTube video ${vid}` },
    };
  }

  // Exact match, then the same page with and without query (e.g. a page with or without ?ref=).
  const exact = dests.find((d) => d.normalized_url === norm);
  if (exact) return { kind: 'existing', id: exact.id };
  const noQuery = norm.split('?')[0];
  const sameBase = dests.find((d) => d.normalized_url.split('?')[0] === noQuery && !youtubeVideoId(d.url));
  if (sameBase) return { kind: 'existing', id: sameBase.id };
  if (!isOwned(raw)) return { kind: 'skip', reason: 'third-party link' };

  // An owned page with no destination yet: propose one named after its host and path.
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const path = u.pathname.replace(/\/+$/, '');
  const hostSlug = slugify(host.replace(/\./g, ' '), 30).replace(/-/g, '_');
  const pathSlug = path ? slugify(path.replace(/\//g, ' '), 28).replace(/-/g, '_') : '';
  const id = `${hostSlug}${pathSlug ? '_' + pathSlug : ''}`.slice(0, 60).replace(/_+$/, '') || 'page';
  // The code's destination word: the first path segment (example.com/call -> "call"), else the host's first label.
  const firstSeg = (path.split('/').filter(Boolean)[0] ?? '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20);
  const firstLabel = host.split('.')[0].replace(/[^a-z0-9]/g, '').slice(0, 20);
  const short = firstSeg.length >= 2 ? firstSeg : firstLabel.length >= 2 ? firstLabel : 'page';
  const clean = new URL(raw);
  for (const k of [...clean.searchParams.keys()]) if (k.toLowerCase().startsWith('utm_')) clean.searchParams.delete(k);
  return { kind: 'create', dest: { id: id.length >= 2 ? id : 'page', short, url: clean.toString(), kind: 'page', label: `${host}${path || '/'}` } };
}
