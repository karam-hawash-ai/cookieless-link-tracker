// Click recording: one D1 row. Runs in waitUntil, after the redirect has already been answered.
// No cookie is read or set and no IP is stored; the network (Cloudflare's asn / asOrganization) is
// read only to mark data-center clicks, never stored.

import type { Env } from '../env.ts';
import { insertClick, type LinkRow } from '../db/repo.ts';
import { parseUa } from './ua.ts';
import { cleanAsn, cleanOrg, isHostingNetwork } from './network.ts';
import { sha256Hex } from './hash.ts';
import { todaysSalt } from '../db/salt.ts';
import { runMaintenance } from '../db/retention.ts';

/** Why a click is not a person. Stored in clicks.bot_reason; NULL = counted. */
export type BotReason = 'ua' | 'prefetch' | 'hosting' | 'no_site_referrer';

// Links that sit on your own website (blog CTAs, site buttons; sources `blog` and `website`). A real click on
// one always carries the site as Referer (strict-origin-when-cross-origin, no rel=noreferrer); a scraper
// fetching the code straight has none. The site's hosts come from SITE_HOSTS; empty = rule off.
const ON_SITE_SOURCES = new Set(['blog', 'website']);

export function siteHosts(spec: string | undefined): Set<string> {
  return new Set((spec ?? '').split(',').map((h) => h.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '')).filter(Boolean));
}

export function botReason(x: {
  uaBot: boolean; purpose: string; source: string | null; referrer: string | null; asn: number | null; asOrg: string | null;
  sites?: Set<string>;
}): BotReason | null {
  if (x.uaBot) return 'ua';
  // Prefetches and previews are not people.
  const p = x.purpose.toLowerCase();
  if (p.includes('prefetch') || p.includes('preview')) return 'prefetch';
  if (isHostingNetwork(x.asn, x.asOrg)) return 'hosting';
  const sites = x.sites ?? new Set<string>();
  if (sites.size && x.source && ON_SITE_SOURCES.has(x.source) && !(x.referrer && sites.has(x.referrer))) return 'no_site_referrer';
  return null;
}

function refHost(req: Request): string | null {
  const r = req.headers.get('Referer');
  if (!r) return null;
  try {
    return new URL(r).hostname.replace(/^www\./, '').slice(0, 120) || null;
  } catch {
    return null;
  }
}

export async function recordClick(env: Env, req: Request, code: string, link: LinkRow | null): Promise<void> {
  const ua = req.headers.get('User-Agent');
  const info = parseUa(ua);
  const purpose = `${req.headers.get('Purpose') ?? ''} ${req.headers.get('Sec-Purpose') ?? ''} ${req.headers.get('X-Moz') ?? ''}`;
  const cf = (req as any).cf ?? {};
  const country = (cf.country as string | undefined) ?? null;
  // The network (an ISP or a data center) decides `hosting` here and is never stored.
  const asn = cleanAsn(cf.asn);
  const asOrg = cleanOrg(cf.asOrganization);
  const referrer = refHost(req);
  const reason = botReason({ uaBot: info.isBot, purpose, source: link?.source ?? null, referrer, asn, asOrg, sites: siteHosts(env.SITE_HOSTS) });
  const isBot = reason !== null;
  const now = new Date();
  const ts = now.toISOString();
  const day = ts.slice(0, 10);
  const ip = req.headers.get('CF-Connecting-IP') ?? '';
  // sha256(day salt | IP | full User-Agent), cut to 20 hex characters. The salt is random, belongs to this
  // UTC day only and is deleted once the day is over (db/salt.ts, db/retention.ts), so the same person
  // counts once a day, tomorrow's hash is unrelated, and a past day's hash cannot be recomputed. The IP
  // itself is used here and never stored. If the salt cannot be read the click is kept without a hash.
  let uniq: string | null = null;
  let firstToday = false;
  try {
    const s = await todaysSalt(env.DB, day);
    if (s) {
      uniq = (await sha256Hex(`${s.salt}|${ip}|${ua ?? ''}`)).slice(0, 20);
      firstToday = s.first;
    }
  } catch (e) {
    console.error('salt', String(e));
  }

  await insertClick(env.DB, {
    ts,
    code,
    known: link ? 1 : 0,
    is_bot: isBot ? 1 : 0,
    country,
    device: info.device,
    os: info.os,
    browser: info.browser,
    referrer_host: referrer,
    uniq_hash: uniq,
    bot_reason: reason,
  });

  // The first click of a UTC day in this isolate also runs the daily maintenance (spent salts, 24-month
  // retention). It runs after the click is saved and answers itself once a day, so it is one cheap read.
  if (firstToday) await runMaintenance(env.DB, now).catch((e) => console.error('maintenance', String(e)));
}
