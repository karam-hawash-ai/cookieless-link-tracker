// Building the final URL of a link, normalising destinations, and finding links in copy.

export interface UtmSet {
  source: string;
  medium: string;
  campaign: string;
  content: string;
  id: string;
}

/** Destination + utm_* + utm_id. Existing query parameters (e.g. ?ref=) are kept; a hash stays last. */
export function buildFinalUrl(destination: string, utm: UtmSet): string {
  const u = new URL(destination);
  u.searchParams.set('utm_source', utm.source);
  u.searchParams.set('utm_medium', utm.medium);
  u.searchParams.set('utm_campaign', utm.campaign);
  u.searchParams.set('utm_content', utm.content);
  u.searchParams.set('utm_id', utm.id);
  return u.toString();
}

/** Comparable form of a destination: https, lowercase host without www, no trailing slash, no utm_*, sorted query. */
export function normalizeUrl(raw: string): string {
  const u = new URL(raw.trim());
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('only http(s) destinations');
  u.protocol = 'https:';
  u.hostname = u.hostname.toLowerCase().replace(/^www\./, '');
  for (const k of [...u.searchParams.keys()]) if (k.toLowerCase().startsWith('utm_')) u.searchParams.delete(k);
  u.searchParams.sort();
  let path = u.pathname.replace(/\/+$/, '');
  const q = u.searchParams.toString();
  return `${u.protocol}//${u.hostname}${path}${q ? '?' + q : ''}${u.hash}`;
}

export function hasUtm(raw: string): boolean {
  try {
    return [...new URL(raw).searchParams.keys()].some((k) => k.toLowerCase().startsWith('utm_'));
  } catch {
    return false;
  }
}

// Bare links in copy are often written without a scheme ("example.com/call").
const URL_RE = /\b(?:https?:\/\/)?(?:www\.)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s<>"')\]]*)?/gi;

const BARE_TLDS = /\.(ai|com|io|co|org|net|dev|app|gg|me|tv|be|link|so|xyz|sh|page|site|store|shop|blog|studio|tech|cloud|online|info|biz|us|uk|ca|au|de|fr|es|it|nl|ch|at|eu|in|jp|br)$/i;

export interface FoundUrl { raw: string; url: string; index: number }

export function findUrls(text: string): FoundUrl[] {
  const out: FoundUrl[] = [];
  for (const m of text.matchAll(URL_RE)) {
    const before = m.index ? text[m.index - 1] : '';
    if (before === '@' || before === '.') continue; // an email address, not a link
    const raw = m[0].replace(/[.,;:!?]+$/, '');
    const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    try {
      new URL(url);
    } catch {
      continue;
    }
    // Skip things like "file.md" or "e.g." that the loose pattern catches: a link written without a
    // scheme must end in a common top-level domain. Links with http(s):// are always kept.
    const host = new URL(url).hostname;
    if (!/^https?:\/\//i.test(raw) && !BARE_TLDS.test(host)) continue;
    out.push({ raw, url, index: m.index ?? 0 });
  }
  return out;
}

// Which links are YOURS (so they must be minted before they ship) comes from the OWNED_HOSTS setting:
// a comma-separated list of hosts (`example.com`, which also covers www.) or host + path prefix
// (`youtube.com/@yourchannel`). Third-party links (docs, GitHub, other people's pages) are left alone.

export interface OwnedRule { host: string; path: string }

let ownedSpec = '';
let ownedRules: OwnedRule[] = [];

export function parseOwned(spec: string): OwnedRule[] {
  return spec
    .split(',')
    .map((x) => x.trim().toLowerCase().replace(/^https?:\/\//, ''))
    .filter(Boolean)
    .map((x) => {
      const slash = x.indexOf('/');
      const host = (slash === -1 ? x : x.slice(0, slash)).replace(/^www\./, '');
      const path = slash === -1 ? '' : x.slice(slash).replace(/\/+$/, '');
      return { host, path };
    });
}

/** Set the owned rules for this isolate (called once per request with env.OWNED_HOSTS; cached). */
export function configureOwned(spec: string): void {
  if (spec === ownedSpec) return;
  ownedSpec = spec;
  ownedRules = parseOwned(spec);
}

export function isOwned(url: string, rules: OwnedRule[] = ownedRules): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const host = u.hostname.toLowerCase().replace(/^(www|m)\./, '');
  const path = u.pathname.toLowerCase();
  return rules.some((r) => host === r.host && (!r.path || path === r.path || path.startsWith(r.path + '/') || path.startsWith(r.path + '?')));
}

/** <PUBLIC_ORIGIN>/<code> → code, else null. */
export function shortCode(url: string, origin: string): string | null {
  try {
    const u = new URL(url);
    const o = new URL(origin);
    if (u.hostname.toLowerCase() !== o.hostname.toLowerCase()) return null;
    const code = u.pathname.replace(/^\/+|\/+$/g, '').toLowerCase();
    return /^[a-z0-9-]{1,120}$/.test(code) ? code : null;
  } catch {
    return null;
  }
}
