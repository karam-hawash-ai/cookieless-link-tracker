// Daily maintenance: delete spent salts, and keep clicks for 24 months (privacy hardening, 2026-11-05).
//
// 1. Salts: every day_salt row older than today (UTC) is deleted (db/salt.ts).
// 2. Retention: clicks older than RETENTION_MONTHS are rolled up into permanent daily totals per link
//    (click_daily, click_daily_country, click_daily_device: report days, counted exactly as /api/summary
//    counts, no hash, nothing per person) and then deleted, bots and unknown codes included. One whole
//    report day at a time, each day in ONE atomic batch: roll-up and delete commit together or not at all.
//    Unknown-code clicks and the smoke-test link are deleted without a roll-up (they never count).
//
// It runs (a) from the daily cron trigger in wrangler.jsonc (src/worker.ts `scheduled`), (b) on the first
// click of each UTC day seen by an isolate (core/track.ts, after the click is saved), and (c) on
// POST /api/maintenance/run. It is idempotent, so concurrent runs are harmless.

import { DAY_OFFSET_HOURS, NOT_SMOKE, reportDay, sweptIdsBetween } from './sweeps.ts';

export const RETENTION_MONTHS = 24;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const OFFSET = DAY_OFFSET_HOURS * HOUR; // report-day offset from UTC (db/sweeps.ts)
/** Bounds one run; anything left is picked up by the next run. */
const MAX_DAYS_PER_RUN = 10;

/**
 * Clicks before this instant are past retention. It is the first report-day boundary at or after
 * `now - months`, so whole days roll up and nothing is ever kept longer than `months` (a click up to a
 * day younger than that may go early, after being rolled up).
 */
export function retentionCutoff(now: Date, months = RETENTION_MONTHS): string {
  const d = new Date(now.getTime());
  d.setUTCMonth(d.getUTCMonth() - months); // a short month overflows forward: deletes more, never less
  const local = d.getTime() + OFFSET;
  const start = Math.floor(local / DAY) * DAY;
  return new Date((local === start ? start : start + DAY) - OFFSET).toISOString();
}

export interface MaintenanceReport {
  ran: boolean;
  reason?: string;
  at: string;
  cutoff: string;
  salts_deleted: number;
  days_rolled: number;
  clicks_deleted: number;
  more_days_waiting: boolean;
}

const changes = (r: unknown): number => Number((r as { meta?: { changes?: number } })?.meta?.changes ?? 0);

/** Rolls one report day (YYYY-MM-DD) up and deletes its clicks, atomically. Returns the clicks deleted. */
async function rollUpDay(db: D1Database, day: string): Promise<number> {
  const from = new Date(Date.parse(`${day}T00:00:00.000Z`) - OFFSET).toISOString();
  const to = new Date(Date.parse(from) + DAY).toISOString();
  const { json } = await sweptIdsBetween(db, from, to);
  const range = `c.ts >= ?2 AND c.ts < ?3 AND c.known = 1 AND c.${NOT_SMOKE}`;
  const counted = 'c.is_bot = 0 AND c.id NOT IN (SELECT value FROM json_each(?4))';
  const bind = (sql: string) => db.prepare(sql).bind(day, from, to, json);
  const res = await db.batch([
    bind(`INSERT OR REPLACE INTO click_daily (day, code, clicks, uniques, bots)
          SELECT ?1, c.code,
                 SUM(CASE WHEN ${counted} THEN 1 ELSE 0 END),
                 COUNT(DISTINCT CASE WHEN ${counted} THEN c.uniq_hash END),
                 SUM(CASE WHEN ${counted} THEN 0 ELSE 1 END)
          FROM clicks c WHERE ${range} GROUP BY c.code`),
    bind(`INSERT OR REPLACE INTO click_daily_country (day, code, country, clicks)
          SELECT ?1, c.code, COALESCE(c.country, '??'), COUNT(*)
          FROM clicks c WHERE ${range} AND ${counted} GROUP BY c.code, COALESCE(c.country, '??')`),
    bind(`INSERT OR REPLACE INTO click_daily_device (day, code, device, os, browser, clicks)
          SELECT ?1, c.code, COALESCE(c.device, 'unknown'), COALESCE(c.os, 'unknown'), COALESCE(c.browser, 'unknown'), COUNT(*)
          FROM clicks c WHERE ${range} AND ${counted}
          GROUP BY c.code, COALESCE(c.device, 'unknown'), COALESCE(c.os, 'unknown'), COALESCE(c.browser, 'unknown')`),
    // The delete takes every click in the window: bots, unknown codes and the smoke link too.
    db.prepare('DELETE FROM clicks WHERE ts >= ?1 AND ts < ?2').bind(from, to),
  ]);
  return changes(res[3]);
}

export async function runMaintenance(
  db: D1Database,
  now: Date = new Date(),
  opts: { force?: boolean; months?: number } = {},
): Promise<MaintenanceReport> {
  const at = now.toISOString();
  const today = at.slice(0, 10);
  const cutoff = retentionCutoff(now, opts.months ?? RETENTION_MONTHS);
  const empty = { at, cutoff, salts_deleted: 0, days_rolled: 0, clicks_deleted: 0, more_days_waiting: false };

  if (!opts.force) {
    const last = await db.prepare("SELECT last_run_at FROM maintenance WHERE name = 'daily'").first<{ last_run_at: string }>();
    if (last && last.last_run_at.slice(0, 10) === today) return { ran: false, reason: 'already_ran_today', ...empty };
  }

  const salts = await db.prepare('DELETE FROM day_salt WHERE day < ?1').bind(today).run();
  let days = 0;
  let deleted = 0;
  let more = false;
  for (;;) {
    const oldest = await db.prepare(`SELECT ${reportDay('MIN(ts)')} AS day FROM clicks WHERE ts < ?1`).bind(cutoff).first<{ day: string | null }>();
    if (!oldest?.day) break;
    if (days >= MAX_DAYS_PER_RUN) { more = true; break; }
    const n = await rollUpDay(db, oldest.day);
    days++;
    deleted += n;
    if (n === 0) break; // nothing left to delete for that day: never loop on it
  }

  const report: MaintenanceReport = { ran: true, at, cutoff, salts_deleted: changes(salts), days_rolled: days, clicks_deleted: deleted, more_days_waiting: more };
  await db.prepare("INSERT INTO maintenance (name, last_run_at, detail) VALUES ('daily', ?1, ?2) ON CONFLICT(name) DO UPDATE SET last_run_at = excluded.last_run_at, detail = excluded.detail")
    .bind(at, JSON.stringify(report)).run();
  return report;
}

/** What the job did and where retention stands. Counts and dates only: never a salt, hash or address. */
export async function maintenanceStatus(db: D1Database, now: Date = new Date()) {
  const [last, oldest, rolled, salts] = await Promise.all([
    db.prepare("SELECT last_run_at, detail FROM maintenance WHERE name = 'daily'").first<{ last_run_at: string; detail: string }>(),
    db.prepare('SELECT MIN(ts) AS ts FROM clicks').first<{ ts: string | null }>(),
    db.prepare('SELECT COUNT(DISTINCT day) AS days, MIN(day) AS first_day, MAX(day) AS last_day FROM click_daily').first<{ days: number; first_day: string | null; last_day: string | null }>(),
    db.prepare('SELECT COUNT(*) AS n, MIN(day) AS oldest_day FROM day_salt').first<{ n: number; oldest_day: string | null }>(),
  ]);
  let report: unknown = null;
  try { report = last ? JSON.parse(last.detail) : null; } catch { /* keep null */ }
  return {
    retention_months: RETENTION_MONTHS,
    cutoff: retentionCutoff(now),
    last_run_at: last?.last_run_at ?? null,
    last_report: report,
    oldest_click: oldest?.ts ?? null,
    rolled_up: { days: rolled?.days ?? 0, first_day: rolled?.first_day ?? null, last_day: rolled?.last_day ?? null },
    salts_held: { count: salts?.n ?? 0, oldest_day: salts?.oldest_day ?? null },
  };
}
