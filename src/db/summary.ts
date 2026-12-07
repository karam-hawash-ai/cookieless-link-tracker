// The one feed a dashboard reads (READ_TOKEN). Bounded: links and content are small tables;
// clicks are aggregated here so the dashboard never pulls raw rows.
// A counted click: known code, not a bot, not the smoke link, not part of a sweep (db/sweeps.ts).
// Daily buckets (per_link_day, per_day, countries, devices) are report days (day_tz, db/sweeps.ts).

import { DAY_OFFSET_HOURS, DAY_TZ, NOT_SMOKE, reportDay, notSwept, sweptIds } from './sweeps.ts';

export async function summary(db: D1Database, days: number) {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const all = async <T>(sql: string, ...b: unknown[]) => (await db.prepare(sql).bind(...b).all<T>()).results;
  const swept = await sweptIds(db, since);
  const human = `c.ts >= ?1 AND c.is_bot = 0 AND c.known = 1 AND c.${NOT_SMOKE} AND ${notSwept('c.id', '?2')}`;
  const day = reportDay('c.ts');

  const [content, links, perLink, perLinkDay, perDay, countries, devices, referrers, hours, unknown, dests, botReasons, totals] = await Promise.all([
    all('SELECT id, kind, title, alias, platform_urls, published_at, created_at FROM content ORDER BY created_at DESC LIMIT 2000'),
    all('SELECT code, mode, content_id, destination_id, source, medium, account, placement, status, created_at FROM links ORDER BY created_at DESC LIMIT 5000'),
    all(`SELECT c.code, COUNT(*) clicks, COUNT(DISTINCT c.uniq_hash) uniques, MIN(c.ts) first_click, MAX(c.ts) last_click
         FROM clicks c WHERE ${human} GROUP BY c.code`, since, swept.json),
    all(`SELECT c.code, ${day} day, COUNT(*) clicks, COUNT(DISTINCT c.uniq_hash) uniques
         FROM clicks c WHERE ${human} GROUP BY c.code, day LIMIT 20000`, since, swept.json),
    all(`SELECT ${day} day, l.source, COUNT(*) clicks FROM clicks c JOIN links l ON l.code = c.code
         WHERE ${human} GROUP BY day, l.source ORDER BY day`, since, swept.json),
    all(`SELECT ${day} day, COALESCE(c.country,'??') country, COUNT(*) clicks FROM clicks c WHERE ${human} GROUP BY day, country LIMIT 20000`, since, swept.json),
    all(`SELECT ${day} day, c.device, c.os, c.browser, COUNT(*) clicks FROM clicks c WHERE ${human} GROUP BY day, c.device, c.os, c.browser LIMIT 20000`, since, swept.json),
    all(`SELECT COALESCE(c.referrer_host,'(none)') referrer, COUNT(*) clicks FROM clicks c WHERE ${human} GROUP BY referrer ORDER BY clicks DESC LIMIT 30`, since, swept.json),
    // Day of week (0 = Sunday) x hour, UTC (hours_tz); a dashboard shifts it to local time.
    all(`SELECT CAST(strftime('%w', c.ts) AS INTEGER) dow, CAST(strftime('%H', c.ts) AS INTEGER) hour, COUNT(*) clicks
         FROM clicks c WHERE ${human} GROUP BY dow, hour`, since, swept.json),
    all(`SELECT code, COUNT(*) hits, MAX(ts) last FROM clicks WHERE ts >= ?1 AND known = 0 AND is_bot = 0 AND ${NOT_SMOKE} GROUP BY code ORDER BY hits DESC LIMIT 50`, since),
    all('SELECT id, url, kind, label, last_checked_at, last_status, last_error FROM destinations WHERE active = 1'),
    // Why known clicks did not count. Rows from before migration 0005 carry no reason ('unrecorded').
    all(`SELECT COALESCE(bot_reason, 'unrecorded') reason, COUNT(*) clicks FROM clicks
         WHERE ts >= ?1 AND known = 1 AND is_bot = 1 AND ${NOT_SMOKE} GROUP BY reason ORDER BY clicks DESC`, since),
    db.prepare(`SELECT SUM(CASE WHEN c.is_bot = 0 AND c.known = 1 AND ${notSwept('c.id', '?2')} THEN 1 ELSE 0 END) clicks,
                       COUNT(DISTINCT CASE WHEN c.is_bot = 0 AND c.known = 1 AND ${notSwept('c.id', '?2')} THEN c.uniq_hash END) uniques,
                       SUM(CASE WHEN c.is_bot = 1 AND c.known = 1 THEN 1 ELSE 0 END) bots,
                       SUM(CASE WHEN c.known = 0 THEN 1 ELSE 0 END) unknown
                FROM clicks c WHERE c.ts >= ?1 AND c.${NOT_SMOKE}`).bind(since, swept.json).first<Record<string, number | null>>(),
  ]);

  // Sweeps count as bots in `bots`; `sweeps` says how many of them looked human on their own.
  const sweeps = swept.humans;
  const reasons: unknown[] = [...botReasons];
  if (sweeps) reasons.push({ reason: 'sweep', clicks: sweeps });

  // Clicks older than the 24-month retention are gone; their permanent daily totals fill in the days the
  // raw table no longer reaches (db/retention.ts). Hours, referrers and bot reasons are not rolled up.
  const sinceDay = new Date(Date.parse(since) + DAY_OFFSET_HOURS * 3_600_000).toISOString().slice(0, 10);
  const rolled = await rolledUp(db, sinceDay);
  let perLinkOut = perLink as RolledLink[];
  let totalsOut: Record<string, number | null> = { ...totals, bots: (totals?.bots ?? 0) + sweeps, sweeps };
  if (rolled) {
    const byCode = new Map(perLinkOut.map((r) => [r.code, { ...r }]));
    for (const r of rolled.perLink) {
      const cur = byCode.get(r.code);
      if (!cur) byCode.set(r.code, r);
      else {
        cur.clicks += r.clicks;
        cur.uniques += r.uniques;
        if (r.first_click && (!cur.first_click || r.first_click < cur.first_click)) cur.first_click = r.first_click;
      }
    }
    perLinkOut = [...byCode.values()];
    totalsOut = {
      ...totalsOut,
      clicks: (Number(totalsOut.clicks) || 0) + rolled.totals.clicks,
      uniques: (Number(totalsOut.uniques) || 0) + rolled.totals.uniques,
      bots: (Number(totalsOut.bots) || 0) + rolled.totals.bots,
    };
  }

  return {
    days, since, generated_at: new Date().toISOString(), day_tz: DAY_TZ, hours_tz: 'UTC',
    totals: totalsOut, content, links,
    per_link: perLinkOut,
    per_link_day: rolled ? [...perLinkDay, ...rolled.perLinkDay] : perLinkDay,
    per_day: rolled ? [...(perDay as unknown[]), ...rolled.perDay] : perDay,
    countries: rolled ? [...countries, ...rolled.countries] : countries,
    devices: rolled ? [...devices, ...rolled.devices] : devices,
    referrers,
    hours, unknown_codes: unknown, destinations: dests, bot_reasons: reasons,
  };
}

interface RolledLink { code: string; clicks: number; uniques: number; first_click: string | null; last_click: string | null }

/** Midnight of a report day, as the UTC instant the raw rows use. */
const dayStart = (day: string) => new Date(Date.parse(`${day}T00:00:00.000Z`) - DAY_OFFSET_HOURS * 3_600_000).toISOString();

/** The permanent daily totals from `sinceDay` on, or null when there are none (the usual case today). */
async function rolledUp(db: D1Database, sinceDay: string) {
  const probe = await db.prepare('SELECT 1 AS x FROM click_daily WHERE day >= ?1 LIMIT 1').bind(sinceDay).first();
  if (!probe) return null;
  const all = async <T>(sql: string) => (await db.prepare(sql).bind(sinceDay).all<T>()).results;
  const [perLinkDay, perDay, countries, devices, perLink, totals] = await Promise.all([
    all('SELECT code, day, clicks, uniques FROM click_daily WHERE day >= ?1 AND clicks > 0 LIMIT 20000'),
    all(`SELECT d.day, l.source, SUM(d.clicks) AS clicks FROM click_daily d JOIN links l ON l.code = d.code
         WHERE d.day >= ?1 AND d.clicks > 0 GROUP BY d.day, l.source ORDER BY d.day`),
    all('SELECT day, country, SUM(clicks) AS clicks FROM click_daily_country WHERE day >= ?1 GROUP BY day, country LIMIT 20000'),
    all('SELECT day, device, os, browser, SUM(clicks) AS clicks FROM click_daily_device WHERE day >= ?1 GROUP BY day, device, os, browser LIMIT 20000'),
    all<{ code: string; clicks: number; uniques: number; first_day: string; last_day: string }>(
      `SELECT code, SUM(clicks) AS clicks, SUM(uniques) AS uniques, MIN(day) AS first_day, MAX(day) AS last_day
       FROM click_daily WHERE day >= ?1 AND clicks > 0 GROUP BY code`),
    db.prepare('SELECT COALESCE(SUM(clicks), 0) AS clicks, COALESCE(SUM(uniques), 0) AS uniques, COALESCE(SUM(bots), 0) AS bots FROM click_daily WHERE day >= ?1')
      .bind(sinceDay).first<{ clicks: number; uniques: number; bots: number }>(),
  ]);
  return {
    perLinkDay, perDay, countries, devices,
    perLink: perLink.map((r): RolledLink => ({
      code: r.code, clicks: r.clicks, uniques: r.uniques, first_click: dayStart(r.first_day), last_click: dayStart(r.last_day),
    })),
    totals: { clicks: totals?.clicks ?? 0, uniques: totals?.uniques ?? 0, bots: totals?.bots ?? 0 },
  };
}
