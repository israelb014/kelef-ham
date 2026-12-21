// "טופס צל": the lock before the sale closes (in the code and in D1 itself), the prize check, and the screen numbers.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { sqliteD1 } from './helpers/sqlite-d1';
import { Db } from '../src/worker/db';
import { ensureSchema } from '../src/worker/bootstrap';
import { insertShadow, getShadow, lottoClosesAt, checkChance, LOCK_MARGIN_MS } from '../src/worker/shadow';
import type { AppEnv } from '../src/worker/common';
import { parseLottoDrawPage } from '../src/shared/lotto-parse';
import type { LottoTicket } from '../src/shared/lotto';
import type { TicketSpec } from '../src/shared/ev';
import {
  checkChanceShadow, checkLottoShadow, shadowPushLine, summaryLine, bigWinTitle, totals, addTotals, series, sinceFilter, playedTicket,
  rollShadows, inArchive, EMPTY_SHADOW_MANIFEST, type Shadow,
} from '../src/shared/shadow';
import { ilToUtc } from '../src/shared/time';

const fx = (f: string) => readFileSync(`tests/fixtures/${f}`, 'utf8');
const C3: TicketSpec = { game: 'c3', picks: [[7], [2], [5], []], stake: 10, draws: 1 };
const LT: LottoTicket = { form: 'regular', double: false, tables: [{ nums: [12, 13, 30, 32, 34, 1], strong: [1] }, { nums: [12, 13, 30, 2, 3, 4], strong: [5] }] };

async function freshDb() {
  const { d1, db } = sqliteD1();
  const wrapped = new Db(d1);
  expect((await ensureSchema(wrapped, true)).state).toBe('created');
  return { env: { DB: wrapped } as unknown as AppEnv, db };
}
const closes = ilToUtc('2026-12-22', '11:00');
const base = { lottery: 'chance' as const, drawNo: 54321, drawDate: '2026-12-22', drawTime: '11:00', closesAt: closes, spec: C3, cost: 10, ev: 0.62 };

describe('shadow lock', () => {
  it('is created only before the sale closes, with a creation time', async () => {
    const { env } = await freshDb();
    expect(await insertShadow(env, base, closes - LOCK_MARGIN_MS)).toBe(false); // too close to the close
    expect(await insertShadow(env, base, closes + 1)).toBe(false);
    expect(await insertShadow(env, base, closes - 3600e3)).toBe(true);
    const s = (await getShadow(env, 'chance', 54321))!;
    expect(s.createdAt).toBe(closes - 3600e3);
    expect(s.spec).toEqual(C3);
    expect(s.checkedAt).toBeNull();
    // a second insert (another cron run, a new random ticket) changes nothing
    expect(await insertShadow(env, { ...base, spec: { ...C3, picks: [[1], [1], [1], []] } }, closes - 1800e3)).toBe(false);
    expect((await getShadow(env, 'chance', 54321))!.spec).toEqual(C3);
  });

  it('cannot be changed in D1 itself: CHECK on the creation time, trigger on every ticket field, the result is final', async () => {
    const { env, db } = await freshDb();
    // created after the close → refused by the table
    expect(() => db.prepare("INSERT INTO shadow (id, lottery, draw_no, draw_date, closes_at, created_at, spec, cost, ev) VALUES ('c:1', 'chance', 1, '2026-12-22', 100, 100, '{}', 5, 0.6)").run()).toThrow(/CHECK/);
    await insertShadow(env, base, closes - 3600e3);
    for (const set of ["spec = '{\"game\":\"c4\"}'", 'cost = 5', 'ev = 0.9', 'closes_at = closes_at + 1', 'created_at = created_at + 1', 'draw_no = 1', "lottery = 'lotto'", "id = 'c:1'"]) {
      expect(() => db.prepare(`UPDATE shadow SET ${set} WHERE id = 'c:54321'`).run(), set).toThrow(/locked/);
    }
    // the check (result columns only) works once
    db.prepare("UPDATE shadow SET checked_at = 1, hits = 2, gross = 7, net = 7, draw_date = '2026-12-22' WHERE id = 'c:54321'").run();
    expect(() => db.prepare("UPDATE shadow SET gross = 70000 WHERE id = 'c:54321'").run()).toThrow(/locked/);
    expect((await getShadow(env, 'chance', 54321))!.gross).toBe(7);
  });

  it('Lotto sale close: the page time, never later than salesClose in rules-lotto.json', () => {
    expect(lottoClosesAt({ closes: '2026-12-22T22:45' })).toEqual({ date: '2026-12-22', at: ilToUtc('2026-12-22', '22:45') });
    expect(lottoClosesAt({ closes: '2026-12-22T23:30' })!.at).toBe(ilToUtc('2026-12-22', '22:45'));
    expect(lottoClosesAt({ closes: '2026-12-22T20:00' })!.at).toBe(ilToUtc('2026-12-22', '20:00'));
    expect(lottoClosesAt({ closes: null })).toBeNull();
  });
});

describe('shadow check in the Worker', () => {
  it('one UPDATE of the same row, the push line, and the separate push for a win above 1,000 ₪ (only if not played)', async () => {
    const { env, db } = await freshDb();
    Object.assign(env, { NTFY_TOPIC: 't', PUBLIC_URL: 'https://w', WEB_URL: 'https://web', ARCHIVE_URL: 'https://a/' });
    const pushes: { title: string; priority?: number }[] = [];
    vi.stubGlobal('fetch', async (u: string, init?: RequestInit) => { if (String(u).startsWith('https://ntfy.sh')) pushes.push(JSON.parse(String(init?.body))); return new Response('{}'); });
    try {
      const c4: TicketSpec = { game: 'c4', picks: [[7], [2], [4], [0]], stake: 5, draws: 1 };
      await insertShadow(env, { ...base, spec: c4, cost: 5 }, closes - 3600e3);
      const before = Number(db.prepare('SELECT COUNT(*) AS n FROM shadow').get()!.n);
      const line = await checkChance(env, { no: 54321, date: '2026-12-22', time: '11:00', cards: [7, 2, 4, 0] });
      expect(line).toMatch(/^טופס הצל: זכה 10,000 ₪ \(\+[\d,.]+ ₪ נטו\)$/);
      expect(Number(db.prepare('SELECT COUNT(*) AS n FROM shadow').get()!.n)).toBe(before);
      const s = (await getShadow(env, 'chance', 54321))!;
      expect(s).toMatchObject({ hits: 4, gross: 10000 });
      expect(s.checkedAt).not.toBeNull();
      expect(pushes.map((p) => [p.title, p.priority])).toEqual([['👻 טופס הצל זכה 10,000 ₪ – לא שיחקת בו', 3]]);
      expect(await checkChance(env, { no: 54321, date: '2026-12-22', time: '11:00', cards: [7, 2, 4, 0] })).toBeNull(); // checked once

      // the same win, but I bought the identical ticket → no "לא שיחקת בו" push
      await insertShadow(env, { ...base, drawNo: 54322, spec: c4, cost: 5 }, closes - 3600e3);
      db.prepare("INSERT INTO tickets (created_at, month, game, picks, stake, draws, first_no, cost, ev, source, lottery) VALUES ('2026-12-22T07:00:00Z', '2026-12', 'c4', '[[7],[2],[4],[0]]', 5, 1, 54322, 5, 0.6, 'push', 'chance')").run();
      await checkChance(env, { no: 54322, date: '2026-12-22', time: '13:00', cards: [7, 2, 4, 0] });
      expect(pushes).toHaveLength(1);
    } finally { vi.unstubAllGlobals(); }
  });
});

describe('shadow prize', () => {
  it('Chance: like a real ticket', () => {
    const drawn = [7, 2, 4, 0];
    expect(checkChanceShadow(C3, drawn)).toEqual({ hits: 2, gross: 7, net: 7 }); // 2 of 3 → 0.7 × 10
    expect(checkChanceShadow({ game: 'c4', picks: [[7], [2], [4], [0]], stake: 5, draws: 1 }, drawn)).toMatchObject({ hits: 4, gross: 10000 });
    expect(checkChanceShadow({ ...C3, picks: [[1], [1], [1], []] }, drawn)).toEqual({ hits: 0, gross: 0, net: 0 });
  });
  it('Lotto: gross and net after tax, best tier', () => {
    const d = parseLottoDrawPage(fx('lotto-draw-3994.html'));
    expect(checkLottoShadow(LT, d)).toEqual({ hits: 3, gross: 9737, net: 9737 });
    const dbl = checkLottoShadow({ ...LT, double: true }, d);
    expect(dbl.gross).toBe(19444 + 30);
    expect(dbl.net).toBe(19474);
  });
  it('push lines', () => {
    expect(shadowPushLine({ lottery: 'chance', spec: C3, cost: 10 }, { hits: 0, gross: 0, net: 0 })).toMatch(/^טופס הצל: ♠\S+ ♥\S+ ♦\S+ – לא זכה \(−10 ₪\)$/);
    expect(shadowPushLine({ lottery: 'chance', spec: C3, cost: 10 }, { hits: 3, gross: 3000, net: 3000 })).toBe('טופס הצל: זכה 3,000 ₪ (+2,990 ₪ נטו)');
    expect(shadowPushLine({ lottery: 'chance', spec: C3, cost: 10 }, { hits: 1, gross: 3, net: 3 })).toBe('טופס הצל: זכה 3 ₪ (−7 ₪ נטו)');
    expect(shadowPushLine({ lottery: 'lotto', spec: LT, cost: 6 }, { hits: 0, gross: 0, net: 0 })).toBe('טופס הצל: 12 13 30 32 34 1 | 1 · 12 13 30 2 3 4 | 5 – לא זכה (−6 ₪)');
    expect(shadowPushLine({ lottery: 'lotto', spec: LT, cost: 6 }, { hits: 3, gross: 100000, net: 65000 })).toBe('טופס הצל: זכה 100,000 ₪ (+64,994 ₪ נטו)');
    expect(bigWinTitle(1500)).toBe('👻 טופס הצל זכה 1,500 ₪ – לא שיחקת בו');
    expect(summaryLine({ n: 7, net: -52.5 }, 120)).toBe('טופס הצל היום: 7 טפסים, נטו −52.5 ₪. מצטבר: +120 ₪');
  });
});

const sh = (o: Partial<Shadow>): Shadow => ({ id: 'c:1', lottery: 'chance', drawNo: 1, drawDate: '2026-12-22', drawTime: '11:00', closesAt: 0, createdAt: 0, spec: C3, cost: 10, ev: 0.6, checkedAt: 1, hits: 0, gross: 0, net: 0, ...o });

describe('shadow screen numbers', () => {
  const list = [
    sh({ id: 'c:1', drawNo: 1, drawDate: '2026-12-22', cost: 10, net: 0 }),
    sh({ id: 'c:2', drawNo: 2, drawDate: '2026-12-22', cost: 10, net: 7, gross: 7 }),
    sh({ id: 'c:3', drawNo: 3, drawDate: '2026-12-23', cost: 5, net: 1000, gross: 1000 }),
    sh({ id: 'c:4', drawNo: 4, drawDate: '2026-12-23', cost: 5, checkedAt: null, net: null, gross: null }),
  ];
  it('totals: invested, won, net and return of the checked ones; the pending one is counted apart', () => {
    const t = totals(list);
    expect(t).toMatchObject({ n: 4, checked: 3, pending: 1, spent: 25, won: 1007, gross: 1007, net: 982 });
    expect(t.returnPct).toBeCloseTo(1007 / 25, 10);
    expect(t.expected).toBeCloseTo(25 * (0.6 - 1), 10);
    expect(totals([]).returnPct).toBeNull();
    expect(addTotals(t, t)).toMatchObject({ n: 8, spent: 50, won: 2014, net: 1964 });
  });
  it('"תתחיל מהיום" only filters the view', () => {
    expect(sinceFilter(list, '2026-12-23').map((s) => s.id)).toEqual(['c:3', 'c:4']);
    expect(sinceFilter(list, null)).toHaveLength(4);
    expect(list).toHaveLength(4);
  });
  it('series: cumulative shadow net vs theoretical EV vs my real tickets, per day', () => {
    const real = {
      tickets: [
        { id: 1, lottery: 'chance', created_at: '2026-12-22T07:31:00Z', cost: 10, ev: 0.6, draws: 1, first_no: 2, picks: C3.picks, game: 'c3', stake: 10 },
        { id: 2, lottery: 'lotto', created_at: '2026-12-22T07:31:00Z', cost: 6, ev: 0.5, draws: 1, first_no: 3997, picks: LT },
      ],
      results: [{ ticket_id: 1, draw_no: 2, draw_date: '2026-12-22', net: 7 }, { ticket_id: 2, draw_no: 3997, draw_date: '2026-12-22', net: 0 }],
    };
    expect(series(list, 'chance', real)).toEqual([
      { date: '2026-12-22', shadow: -13, ev: -8, real: -3 },
      { date: '2026-12-23', shadow: 982, ev: -10, real: -3 },
    ]);
    expect(series(list, 'chance', real, '2026-12-23')).toEqual([{ date: '2026-12-23', shadow: 995, ev: -2, real: 0 }]);
    expect(series(list, 'lotto', real)).toEqual([{ date: '2026-12-22', shadow: 0, ev: 0, real: -6 }]);
  });
  it('"שיחקתי בו": a real ticket of the same game, the same cards and stake, that covers the draw', () => {
    const t = { id: 9, lottery: 'chance', created_at: '', cost: 10, ev: 0.6, draws: 3, first_no: 1, picks: [[7], [2], [5], []], game: 'c3', stake: 10 };
    expect(playedTicket(sh({ drawNo: 2 }), [t])?.id).toBe(9);
    expect(playedTicket(sh({ drawNo: 4 }), [t])).toBeNull();                // draws 1–3 only
    expect(playedTicket(sh({ drawNo: 2 }), [{ ...t, stake: 5 }])).toBeNull();
    expect(playedTicket(sh({ drawNo: 2 }), [{ ...t, picks: [[7], [2], [6], []] }])).toBeNull();
    expect(playedTicket(sh({ drawNo: 2 }), [{ ...t, lottery: 'lotto' }])).toBeNull();
    const lt = { id: 5, lottery: 'lotto', created_at: '', cost: 6, ev: 0.5, draws: 1, first_no: 3997, picks: { ...LT, tables: [...LT.tables].reverse().map((tb) => ({ nums: [...tb.nums].sort((a, b) => a - b), strong: tb.strong })) } };
    expect(playedTicket(sh({ lottery: 'lotto', drawNo: 3997, spec: LT }), [lt])?.id).toBe(5);  // order of tables and numbers does not matter
    expect(playedTicket(sh({ lottery: 'lotto', drawNo: 3997, spec: { ...LT, double: true } }), [lt])).toBeNull();
  });
  it('monthly roll: checked shadows of finished months, once; the Worker never counts them twice', () => {
    const files = new Map();
    const recent = [...list, sh({ id: 'l:3997', lottery: 'lotto', drawNo: 3997, drawDate: '2027-01-02', spec: LT, cost: 6, net: 0 })];
    const out = rollShadows(EMPTY_SHADOW_MANIFEST, files, recent, '2027-01-01', 5);
    expect(out.added).toBe(3); // c:4 is not checked, l:3997 is in January
    expect(out.manifest).toMatchObject({ until: '2027-01-01', rolledAt: 5, total: 3, years: [{ year: 2026, file: '2026.json', n: 3 }] });
    expect(out.manifest.totals.chance).toMatchObject({ checked: 3, spent: 25, won: 1007 });
    expect(rollShadows(out.manifest, files, recent, '2027-01-01', 6).added).toBe(0);
    expect(recent.filter((s) => inArchive(s, out.manifest)).map((s) => s.id)).toEqual(['c:1', 'c:2', 'c:3']);
    expect(inArchive(sh({ checkedAt: 9 }), out.manifest)).toBe(false); // checked after the roll read the Worker
  });
});
