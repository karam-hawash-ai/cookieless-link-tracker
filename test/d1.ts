// A real SQLite behind the D1 calls this code makes, with every migration applied.
// prepare/bind/all/first/run (run answers meta.changes) and batch (atomic: all statements or none).

import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

export function d1() {
  const db = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(f, dir), 'utf8'));
  const plain = (r: unknown) => (r ? { ...(r as object) } : null);
  const exec = (sql: string, args: unknown[]) => ({ success: true, meta: { changes: Number(db.prepare(sql).run(...(args as never[])).changes) } });
  const stmt = (sql: string, args: unknown[] = []) => ({
    sql,
    args,
    bind: (...a: unknown[]) => stmt(sql, a),
    all: async () => ({ results: db.prepare(sql).all(...(args as never[])).map(plain) }),
    first: async () => plain(db.prepare(sql).get(...(args as never[]))),
    run: async () => exec(sql, args),
  });
  const batch = async (list: Array<ReturnType<typeof stmt>>) => {
    db.exec('BEGIN');
    try {
      const out = list.map((s) => exec(s.sql, s.args));
      db.exec('COMMIT');
      return out;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  };
  return { raw: db, d1: { prepare: (sql: string) => stmt(sql), batch } as unknown as D1Database };
}
