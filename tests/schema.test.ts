import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { sqliteD1 } from './helpers/sqlite-d1';
import { Db } from '../src/worker/db';
import { ensureSchema } from '../src/worker/bootstrap';
import { SCHEMA_STATEMENTS, SCHEMA_V2_STATEMENTS, SCHEMA_VERSION, ALTER_TICKETS_LOTTERY } from '../src/worker/schema';

describe('D1 schema', () => {
  it('has the 8 tables and only the 2 indexes a query uses, and is idempotent', () => {
    const db = new DatabaseSync(':memory:');
    for (let i = 0; i < 2; i++) for (const s of SCHEMA_STATEMENTS) db.exec(s);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => r.name);
    expect(tables).toEqual(['auth_fails', 'buy_tokens', 'draws', 'meta', 'promos', 'push_log', 'ticket_results', 'tickets']);
    for (const st of SCHEMA_V2_STATEMENTS) db.exec(st);
    expect(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'lotto_draws'").get()!.n).toBe(1);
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
    expect(meta.results.map((r) => r.k)).toEqual(['lotto_migration', 'migration', 'schema']);
    expect(Number(meta.results[2].v)).toBe(SCHEMA_VERSION);
    expect(JSON.parse(meta.results[1].v).state).toBe('pending');

    expect((await ensureSchema(new Db(d1), true)).state).toBe('ready');
  });
});

describe('upgrade from schema v1 (v1.0.0) to v2 (Lotto)', () => {
  it('keeps tickets, money and settings; adds only lotto_draws and tickets.lottery', async () => {
    const { d1, db } = sqliteD1();
    for (const st of SCHEMA_STATEMENTS) db.exec(st);
    db.exec("INSERT INTO meta (k, v) VALUES ('schema', '1'), ('settings', '{\"budget\":300,\"profile\":\"big\"}'), ('migration', '{\"state\":\"done\"}')");
    db.exec("INSERT INTO tickets (created_at, month, game, picks, stake, draws, first_no, cost, ev, source) VALUES ('2026-12-22T07:00:00Z', '2026-12', 'c3', '[[1],[],[2],[3]]', 10, 1, 54200, 10, 0.7, 'manual')");
    db.exec("INSERT INTO ticket_results (ticket_id, draw_no, draw_date, month, hits, gross, net, checked_at) VALUES (1, 54200, '2026-12-22', '2026-12', 1, 3, 3, 'x')");
    expect((await ensureSchema(new Db(d1), true)).state).toBe('created');
    const t = db.prepare('SELECT id, game, cost, lottery FROM tickets').all();
    expect(t).toEqual([{ id: 1, game: 'c3', cost: 10, lottery: 'chance' }]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM ticket_results').get()!.n).toBe(1);
    expect(JSON.parse(String(db.prepare("SELECT v FROM meta WHERE k = 'settings'").get()!.v)).budget).toBe(300);
    expect(JSON.parse(String(db.prepare("SELECT v FROM meta WHERE k = 'migration'").get()!.v)).state).toBe('done'); // Chance not redone
    expect(JSON.parse(String(db.prepare("SELECT v FROM meta WHERE k = 'lotto_migration'").get()!.v)).state).toBe('pending');
    expect((await ensureSchema(new Db(d1), true)).state).toBe('ready');
    expect(ALTER_TICKETS_LOTTERY).toMatch(/^ALTER TABLE tickets ADD COLUMN/);
  });
});

describe('upgrade from schema v2 (v1.1.0) to v3 (טופס צל)', () => {
  it('adds only the shadow table and its lock trigger; tickets, Lotto draws and the finished migrations stay', async () => {
    const { d1, db } = sqliteD1();
    for (const st of [...SCHEMA_STATEMENTS, ...SCHEMA_V2_STATEMENTS, ALTER_TICKETS_LOTTERY]) db.exec(st);
    db.exec("INSERT INTO meta (k, v) VALUES ('schema', '2'), ('migration', '{\"state\":\"done\"}'), ('lotto_migration', '{\"state\":\"done\"}')");
    db.exec("INSERT INTO tickets (created_at, month, game, picks, stake, draws, first_no, cost, ev, source, lottery) VALUES ('2026-12-22T07:00:00Z', '2026-12', 'lotto', '{}', 3, 1, 3997, 6, 0.5, 'push', 'lotto')");
    db.exec("INSERT INTO lotto_draws (no, date, nums, strong, source) VALUES (3996, '2026-12-19', '9.15.25.26.28.35', 1, 'pais')");
    expect((await ensureSchema(new Db(d1), true)).state).toBe('created');
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name IN ('shadow', 'shadow_lock') ORDER BY name").all().map((r) => r.name)).toEqual(['shadow', 'shadow_lock']);
    expect(db.prepare('SELECT lottery, cost FROM tickets').all()).toEqual([{ lottery: 'lotto', cost: 6 }]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM lotto_draws').get()!.n).toBe(1);
    for (const k of ['migration', 'lotto_migration']) expect(JSON.parse(String(db.prepare('SELECT v FROM meta WHERE k = ?').get(k)!.v)).state).toBe('done');
    expect(Number(db.prepare("SELECT v FROM meta WHERE k = 'schema'").get()!.v)).toBe(3);
    // no hidden index for the new table either
    expect(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'index' AND sql IS NULL").get()!.n).toBe(0);
  });
});
