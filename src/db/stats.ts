// Read-side aggregates for the MCP clicks_summary. Counted the same way as summary.ts (the dashboard feed):
// known codes only, no bots, not the smoke link, no sweeps (db/sweeps.ts), report days (DAY_OFFSET_HOURS).

import { DAY_TZ, NOT_SMOKE, reportDay, notSwept, sweptIds } from './sweeps.ts';

const GROUPS = {
  code: 'c.code',
  content: "COALESCE(l.content_id, '(unknown)')",
  source: "COALESCE(l.source, '(unknown)')",
  day: reportDay('c.ts'),
  country: "COALESCE(c.country, '??')",
  device: 'c.device',
} as const;

export async function clickSummary(db: D1Database, days: number, groupBy: keyof typeof GROUPS, content?: string) {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const swept = await sweptIds(db, since);
  const col = GROUPS[groupBy];
  const where = ['c.ts >= ?1', 'c.is_bot = 0', 'c.known = 1', `c.${NOT_SMOKE}`, notSwept('c.id', '?2')];
  const binds: unknown[] = [since, swept.json];
  if (content) {
    where.push('(l.content_id = ?3 OR l.content_id IN (SELECT id FROM content WHERE alias = ?3 OR ext_key = ?3))');
    binds.push(content);
  }
  const sql = `SELECT ${col} AS key, COUNT(*) AS clicks, COUNT(DISTINCT c.uniq_hash) AS unique_clicks, MAX(c.ts) AS last_click
    FROM clicks c LEFT JOIN links l ON l.code = c.code
    WHERE ${where.join(' AND ')} GROUP BY key ORDER BY clicks DESC LIMIT 500`;
  const { results } = await db.prepare(sql).bind(...binds).all();
  const bots = await db
    .prepare(`SELECT COUNT(*) AS n FROM clicks WHERE ts >= ?1 AND is_bot = 1 AND known = 1 AND ${NOT_SMOKE}`)
    .bind(since)
    .first<{ n: number }>();
  // Sweeps are bots too; sweeps_excluded says how many of bots_excluded they were.
  return {
    days, group_by: groupBy, since, day_tz: DAY_TZ, rows: results,
    bots_excluded: (bots?.n ?? 0) + swept.humans, sweeps_excluded: swept.humans,
  };
}
