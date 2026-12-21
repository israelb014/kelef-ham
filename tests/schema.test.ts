import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { Db } from '../src/worker/db';
import { ensureSchema } from '../src/worker/bootstrap';
import { SCHEMA_STATEMENTS, SCHEMA_VERSION } from '../src/worker/schema';

/** D1-shaped wrapper over a real in-memory SQLite. `blocked` simulates an exhausted daily write quota. */
function sqliteD1() {
  const db = new DatabaseSync(':memory:');
  const state = { blocked: false };
  const isRead = (sql: string) => /^\s*select/i.test(sql);
  const exec = (sql: string, args: unknown[]) => {
    if (!isRead(sql) && state.blocked) throw new Error('D1_ERROR: Exceeded daily rows written limit');
    const st = db.prepare(sql);
    if (isRead(sql)) return { results: st.all(...(args as never[])), meta: { rows_written: 0 } };
    const r = st.run(...(args as never[]));
    return { results: [], meta: { rows_written: Number(r.changes) } };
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
  return { d1: d1 as unknown as D1Database, db, state };
}

describe('D1 schema', () => {
  it('has the 8 tables and only the 2 indexes a query uses, and is idempotent', () => {
    const db = new DatabaseSync(':memory:');
    for (let i = 0; i < 2; i++) for (const s of SCHEMA_STATEMENTS) db.exec(s);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => r.name);
    expect(tables).toEqual(['auth_fails', 'buy_tokens', 'draws', 'meta', 'promos', 'push_log', 'ticket_results', 'tickets']);
    const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL ORDER BY name").all().map((r) => r.name);
    expect(indexes).toEqual(['auth_fails_ip', 'tickets_range']);
    // no hidden autoindex anywhere (WITHOUT ROWID / INTEGER PRIMARY KEY)
    expect(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'index' AND sql IS NULL").get()!.n).toBe(0);
  });

  it('is created by the Worker on the first run that can write, quietly retried while the quota is exhausted', async () => {
    const { d1, state } = sqliteD1();
    expect((await ensureSchema(new Db(d1), false)).state).toBe('missing'); // HTTP never creates it

    state.blocked = true;
    const failed = await ensureSchema(new Db(d1), true);
    expect(failed.state).toBe('failed');
    expect((await ensureSchema(new Db(d1), false)).state).toBe('missing'); // atomic: nothing half-made

    state.blocked = false;
    const db = new Db(d1);
    expect((await ensureSchema(db, true)).state).toBe('created');
    expect(db.written).toBeGreaterThan(0);
    const meta = await d1.prepare('SELECT k, v FROM meta ORDER BY k').all<{ k: string; v: string }>();
    expect(meta.results.map((r) => r.k)).toEqual(['migration', 'schema']);
    expect(Number(meta.results[1].v)).toBe(SCHEMA_VERSION);
    expect(JSON.parse(meta.results[0].v).state).toBe('pending');

    expect((await ensureSchema(new Db(d1), true)).state).toBe('ready');
  });
});
