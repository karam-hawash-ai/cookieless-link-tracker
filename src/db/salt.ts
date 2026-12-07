// The daily salt behind clicks.uniq_hash (privacy hardening, 2026-11-05).
//
// One random salt per UTC day lives in D1 table `day_salt` for that day only; maintenance
// (db/retention.ts) deletes every salt older than today, so a past day's hashes can no longer be
// recomputed from an IP address and user agent. There is no long-lived secret behind the hash.
//
// Within one isolate only today's salt is kept in memory (a new day replaces it), so a click costs no
// D1 read for the salt after the first one of the day.

import { randomHex } from '../core/hash.ts';

let cached: { day: string; salt: string } | null = null;

const utcToday = () => new Date().toISOString().slice(0, 10);

/**
 * The salt for UTC `day`, created on first use. `first` is true when this isolate had to read or create
 * it (the first click of the day here), the cue to run the daily maintenance. Null for a day that is
 * not today and has no salt left (a click straddling midnight): that click simply gets no hash.
 */
export async function todaysSalt(db: D1Database, day: string): Promise<{ salt: string; first: boolean } | null> {
  if (cached && cached.day === day) return { salt: cached.salt, first: false };
  const read = () => db.prepare('SELECT salt FROM day_salt WHERE day = ?1').bind(day).first<{ salt: string }>();
  let row = await read();
  if (!row) {
    if (day !== utcToday()) return null; // never re-create a past day's salt
    // Two isolates may race here: INSERT OR IGNORE keeps the first, and both then read the same row.
    await db.prepare('INSERT OR IGNORE INTO day_salt (day, salt, created_at) VALUES (?1, ?2, ?3)')
      .bind(day, randomHex(32), new Date().toISOString()).run();
    row = await read();
  }
  if (!row) throw new Error('day salt missing after insert');
  if (!cached || cached.day < day) cached = { day, salt: row.salt }; // yesterday's salt leaves memory here
  return { salt: row.salt, first: true };
}

/** Tests only: forget the in-memory salt. */
export function resetSaltCache(): void {
  cached = null;
}
