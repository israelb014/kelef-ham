import { DatabaseSync } from 'node:sqlite';

export interface WriteLog { sql: string; args: unknown[]; rows: number }
/** D1-shaped wrapper over a real in-memory SQLite. `blocked` simulates an exhausted daily write quota. */
export function sqliteD1() {
  const db = new DatabaseSync(':memory:');
  const state = { blocked: false };
  const log: WriteLog[] = [];
  const isRead = (sql: string) => /^\s*select/i.test(sql);
  const exec = (sql: string, args: unknown[]) => {
    if (!isRead(sql) && state.blocked) throw new Error('D1_ERROR: Exceeded daily rows written limit');
    const st = db.prepare(sql);
    if (isRead(sql)) return { results: st.all(...(args as never[])), meta: { rows_written: 0 } };
    if (/\bRETURNING\b/i.test(sql)) { const rows = st.all(...(args as never[])); log.push({ sql, args, rows: rows.length }); return { results: rows, meta: { rows_written: rows.length, changes: rows.length } }; }
    const r = st.run(...(args as never[]));
    log.push({ sql, args, rows: Number(r.changes) });
    return { results: [], meta: { rows_written: Number(r.changes), changes: Number(r.changes) } };
  };
  const mk = (sql: string, args: unknown[] = []): unknown => ({
    sql, args,
    bind: (...a: unknown[]) => mk(sql, a),
    all: async () => exec(sql, args),
    run: async () => exec(sql, args),
    first: async () => (exec(sql, args).results[0] ?? null),
  });
  const d1 = {
    prepare: (sql: string) => mk(sql),
    batch: async (stmts: { sql: string; args: unknown[] }[]) => {
      db.exec('BEGIN');
      try { const out = stmts.map((s) => exec(s.sql, s.args)); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  };
  return { d1: d1 as unknown as D1Database, db, state, log };
}

