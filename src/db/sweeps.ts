// What every click count shares: the smoke link never counts, days are report days (DAY_OFFSET_HOURS), and link sweeps
// are found at read time (no schema change, and old rows are cleaned too).
//
// A sweep is a script opening links, not a person tapping one:
//  (a) one visitor hash opening 3 or more different codes within 10 seconds (a bio page's links in 2 s);
//  (b) one visitor hash opening links of one content piece to 2 or more destinations within 90 seconds
//      (the post's booking + community + video links one after another).
// Every click in such a window is dropped from the human counts, bot or not on its own.

/** The smoke test (scripts/smoke.mjs) clicks its own test link; it never counts anywhere. */
export const NOT_SMOKE = "code NOT LIKE 'product-link-tracker-smoke-test%'";

/**
 * Daily buckets are "report days": UTC shifted by DAY_OFFSET_HOURS (a fixed offset, no daylight saving).
 * 0 = UTC days. Set it to your timezone's offset (e.g. -5, 1, 5.5, 9) BEFORE you collect real clicks:
 * the 24-month roll-up stores totals per report day, so changing it later mixes two day boundaries.
 */
export const DAY_OFFSET_HOURS = 0;
export const DAY_TZ = DAY_OFFSET_HOURS === 0 ? 'UTC' : `UTC${DAY_OFFSET_HOURS > 0 ? '+' : ''}${DAY_OFFSET_HOURS}`;
const OFFSET_MIN = Math.round(DAY_OFFSET_HOURS * 60);
export const reportDay = (col: string) => `date(${col}, '${OFFSET_MIN >= 0 ? '+' : ''}${OFFSET_MIN} minutes')`;

export const SWEEP_CODES_MS = 10_000;
export const SWEEP_CODES_MIN = 3;
export const SWEEP_PIECE_MS = 90_000;

export interface SweepRow { id: number; ts: string; code: string; uniq_hash: string | null; content_id: string; destination_id: string; is_bot?: number }

/** Ids of the clicks that belong to a sweep. Pure. */
export function findSweeps(rows: SweepRow[]): Set<number> {
  const out = new Set<number>();
  const byHash = new Map<string, Array<SweepRow & { ms: number }>>();
  for (const r of rows) {
    if (!r.uniq_hash) continue;
    const ms = Date.parse(r.ts);
    if (!Number.isFinite(ms)) continue;
    const g = byHash.get(r.uniq_hash);
    if (g) g.push({ ...r, ms }); else byHash.set(r.uniq_hash, [{ ...r, ms }]);
  }
  for (const g of byHash.values()) {
    if (g.length < 2) continue;
    g.sort((a, b) => a.ms - b.ms);
    for (let i = 0; i < g.length; i++) {
      // (a) the window starting at this click
      const codes = new Set<string>();
      let j = i;
      while (j < g.length && g[j].ms - g[i].ms <= SWEEP_CODES_MS) codes.add(g[j++].code);
      if (codes.size >= SWEEP_CODES_MIN) for (let k = i; k < j; k++) out.add(g[k].id);
      // (b) a later click of the same piece to another destination
      for (let k = i + 1; k < g.length && g[k].ms - g[i].ms <= SWEEP_PIECE_MS; k++) {
        if (g[k].content_id === g[i].content_id && g[k].destination_id !== g[i].destination_id) {
          out.add(g[i].id);
          out.add(g[k].id);
        }
      }
    }
  }
  return out;
}

/**
 * The swept click ids since `since`, as a JSON array to bind into `NOT IN (SELECT value FROM json_each(?))`.
 * One read of the known clicks (plus 90 s before `since`, so a sweep across the edge is whole).
 */
export async function sweptIds(db: D1Database, since: string): Promise<{ ids: Set<number>; json: string; humans: number }> {
  const from = new Date(Date.parse(since) - SWEEP_PIECE_MS).toISOString();
  const { results } = await db
    .prepare(`SELECT c.id, c.ts, c.code, c.uniq_hash, c.is_bot, l.content_id, l.destination_id
              FROM clicks c JOIN links l ON l.code = c.code
              WHERE c.ts >= ?1 AND c.known = 1 AND c.uniq_hash IS NOT NULL AND c.${NOT_SMOKE}`)
    .bind(from)
    .all<SweepRow>();
  const ids = findSweeps(results);
  let humans = 0;
  for (const r of results) {
    if (r.ts < since) ids.delete(r.id);
    else if (ids.has(r.id) && !r.is_bot) humans++;
  }
  // humans: swept clicks that would otherwise have counted as people.
  return { ids, json: JSON.stringify([...ids]), humans };
}

/**
 * The swept click ids among clicks in [from, to), as the same JSON array. Used by the roll-up before old
 * clicks are deleted, so a rolled-up day counts exactly what /api/summary would have counted. Reads 90 s
 * either side of the window so a sweep across its edge is whole.
 */
export async function sweptIdsBetween(db: D1Database, from: string, to: string): Promise<{ ids: Set<number>; json: string }> {
  const lo = new Date(Date.parse(from) - SWEEP_PIECE_MS).toISOString();
  const hi = new Date(Date.parse(to) + SWEEP_PIECE_MS).toISOString();
  const { results } = await db
    .prepare(`SELECT c.id, c.ts, c.code, c.uniq_hash, c.is_bot, l.content_id, l.destination_id
              FROM clicks c JOIN links l ON l.code = c.code
              WHERE c.ts >= ?1 AND c.ts < ?2 AND c.known = 1 AND c.uniq_hash IS NOT NULL AND c.${NOT_SMOKE}`)
    .bind(lo, hi)
    .all<SweepRow>();
  const ids = findSweeps(results);
  return { ids, json: JSON.stringify([...ids]) };
}

/** SQL: this click is not part of a sweep. Bind the JSON from sweptIds at `param`. */
export const notSwept = (col: string, param: string) => `${col} NOT IN (SELECT value FROM json_each(${param}))`;
