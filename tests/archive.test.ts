import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildArchive, yearFileDraws, rollInto, decodeArchive, type YearFile } from '../src/shared/archive';
import { parseCsv, type ParsedDraw } from '../src/shared/parse';
import { Db, SOFT_LIMIT } from '../src/worker/db';

const csv = parseCsv(String(readFileSync('tests/fixtures/chance-head.csv', 'utf8')));
const d = (no: number, date: string, c = [1, 2, 3, 4], time: string | null = null): ParsedDraw => ({ no, date, time, cards: c });

describe('static archive files', () => {
  it('one file per year, round-trips every draw', () => {
    const { manifest, files } = buildArchive(csv);
    expect(files.map((f) => f.year)).toEqual([1994, 2026]);
    expect(manifest.total).toBe(csv.length);
    expect(manifest.lastNo).toBe(54116);
    expect(manifest.tail[0].no).toBe(54116);
    const back = files.flatMap(yearFileDraws);
    expect(back.length).toBe(csv.length);
    expect(back.at(-1)).toEqual(csv[0]); // CSV is newest first
    expect(back[0]).toEqual(csv.at(-1));
  });
  it('monthly roll appends only newer draws and touches only their year', () => {
    const { manifest, files } = buildArchive(csv);
    const map = new Map<number, YearFile>(files.map((f) => [f.year, f]));
    const out = rollInto(manifest, map, [d(54116, '2026-12-20'), d(54117, '2026-12-21', [7, 7, 7, 7], '09:00'), d(54118, '2026-12-21', [0, 0, 0, 0], '11:00')]);
    expect(out.added).toBe(2);
    expect(out.changed.map((f) => f.year)).toEqual([2026]);
    expect(out.manifest.lastNo).toBe(54118);
    expect(out.manifest.total).toBe(csv.length + 2);
    expect(yearFileDraws(out.changed[0]).at(-1)).toEqual(d(54118, '2026-12-21', [0, 0, 0, 0], '11:00'));
    expect(rollInto(out.manifest, new Map([...map, [2026, out.changed[0]]]), [d(54118, '2026-12-21')]).added).toBe(0);
  });
  it('a new year gets its own file', () => {
    const { manifest, files } = buildArchive(csv);
    const out = rollInto(manifest, new Map(files.map((f) => [f.year, f])), [d(54400, '2027-01-03')]);
    expect(out.changed.map((f) => f.year)).toEqual([2027]);
    expect(out.manifest.years.at(-1)!.file).toBe('2027.json');
  });
  it('decode merges static files with newer D1 draws, without duplicates', () => {
    const { files } = buildArchive(csv);
    const a = decodeArchive(files, [d(54116, '2026-12-20'), d(54117, '2026-12-21', [5, 6, 7, 0])]);
    expect(a.n).toBe(csv.length + 1);
    expect([...a.cards.slice(-4)]).toEqual([5, 6, 7, 0]);
    expect(a.days.at(-1)).toBe('2026-12-21');
    expect(a.lastNo).toBe(54117);
  });
});

/** Minimal fake of the D1 API that reports rows_written like D1 does. */
function fakeD1(written: number[], counter?: { date: string; n: number }) {
  const store = new Map<string, string>(counter ? [['writes', JSON.stringify(counter)]] : []);
  const stmt = (sql: string, args: unknown[] = []): D1PreparedStatement => ({
    bind: (...a: unknown[]) => stmt(sql, a),
    first: async () => (sql.startsWith('SELECT v FROM meta') && store.has(String(args[0])) ? { v: store.get(String(args[0])) } : null),
    run: async () => {
      if (sql.includes('INSERT INTO meta')) { const old = store.get('writes'); const o = old ? JSON.parse(old) : null; store.set('writes', JSON.stringify(o && o.date === args[1] ? { ...o, n: o.n + Number(args[2]) } : { date: args[1], n: args[2] })); return { meta: { rows_written: 1 } }; }
      return { meta: { rows_written: written.shift() ?? 1 } };
    },
    all: async () => ({ results: [], meta: { rows_written: 0 } }),
  }) as unknown as D1PreparedStatement;
  return { raw: { prepare: (sql: string) => stmt(sql), batch: async () => [] } as unknown as D1Database, store };
}

describe('D1 write counter', () => {
  const now = () => new Date('2026-12-22T10:00:00Z');
  it('counts rows written and saves the daily total once per invocation', async () => {
    const f = fakeD1([1, 3]);
    const db = new Db(f.raw, now);
    await db.load();
    await db.prepare('INSERT INTO draws VALUES (?)').bind(1).run();
    await db.prepare('INSERT INTO x VALUES (?)').bind(1).run();
    expect(db.written).toBe(4);
    await db.flush();
    expect(JSON.parse(f.store.get('writes')!)).toEqual({ date: '2026-12-22', n: 5 });
  });
  it('a read-only invocation writes nothing at all', async () => {
    const f = fakeD1([]);
    const db = new Db(f.raw, now);
    await db.load(); await db.flush();
    expect(f.store.has('writes')).toBe(false);
  });
  it('stops non-essential writes above 50,000 and alerts once', async () => {
    const f = fakeD1([], { date: '2026-12-22', n: SOFT_LIMIT - 1 });
    const db = new Db(f.raw, now);
    await db.load();
    expect(db.nonEssentialAllowed).toBe(true);
    expect(db.shouldAlert()).toBe(false);
    await db.prepare('INSERT INTO draws VALUES (1)').run();
    expect(db.nonEssentialAllowed).toBe(false);
    expect(db.shouldAlert()).toBe(true);
    expect(db.shouldAlert()).toBe(false);
  });
  it('a new UTC day starts from zero', async () => {
    const f = fakeD1([], { date: '2026-12-21', n: 99000 });
    const db = new Db(f.raw, now);
    await db.load();
    expect(db.total).toBe(0);
    expect(db.nonEssentialAllowed).toBe(true);
  });
});
