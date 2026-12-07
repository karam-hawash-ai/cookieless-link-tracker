// Link codes: readable, unique, never reused. `<content>-<destination short>`, then a placement suffix,
// then source and placement, when a sibling already holds the shorter form; then -2, -3.

const SOURCE_ABBR: Record<string, string> = {
  youtube: 'yt', youtube_shorts: 'ys', instagram: 'ig', tiktok: 'tt', facebook: 'fb', linkedin: 'li',
  x: 'x', threads: 'th', community: 'cm', reddit: 'rd', newsletter: 'nl', blog: 'bl', email: 'em',
  meta: 'meta', google_ads: 'ga', website: 'web', podcast: 'pod', whatsapp: 'wa', qr: 'qr', spoken: 'say', dm: 'dm',
};
const PLACEMENT_ABBR: Record<string, string> = {
  description: 'd', pinned_comment: 'pc', caption: 'c', first_comment: 'fc', reply: 'r',
  channel_links: 'cl', bio: 'bio', cta: 'cta', body: 'b', header: 'h', footer: 'f', button: 'btn',
  slide: 's', on_screen: 'os', checkout: 'co', preview: 'pv', comment_reply: 'cr', link: 'l',
};

export const CODE_MAX = 120;

export function codeCandidates(contentId: string, destShort: string, source: string, placement: string, mode: string): string[] {
  const base = `${contentId}-${destShort}`.slice(0, CODE_MAX - 12).replace(/-+$/, '');
  const s = SOURCE_ABBR[source] ?? source.replace(/_/g, '');
  const p = PLACEMENT_ABBR[placement] ?? placement.replace(/_/g, '');
  const m = mode === 'direct' ? '-dl' : '';
  return [`${base}${m}`, `${base}-${p}${m}`, `${base}-${s}-${p}${m}`];
}

export function pickCode(candidates: string[], taken: (code: string) => boolean): string {
  for (const c of candidates) if (!taken(c)) return c;
  const last = candidates[candidates.length - 1];
  for (let n = 2; n < 10000; n++) if (!taken(`${last}-${n}`)) return `${last}-${n}`;
  throw new Error('no free code');
}
