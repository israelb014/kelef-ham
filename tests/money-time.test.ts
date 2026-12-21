import { describe, it, expect } from 'vitest';
import { budgetState, dailyAllowance } from '../src/shared/money';
import { ilToUtc, ilParts, nextDraw, slotsAfter } from '../src/shared/time';
import { buildChunks, appendToChunk, decodeArchive } from '../src/shared/archive';
import { recommend, seededRng } from '../src/shared/strategy';

describe('budget and profit lock', () => {
  it('a losing month: remaining = budget − spent + won', () => {
    const b = budgetState({ month: '2026-12', spent: 50, won: 10, expected: 35 }, 200);
    expect(b.remaining).toBe(160); expect(b.locked).toBe(0);
  });
  it('a winning month locks half of the profit', () => {
    const b = budgetState({ month: '2026-12', spent: 50, won: 150, expected: 35 }, 200);
    expect(b.net).toBe(100); expect(b.locked).toBe(50); expect(b.remaining).toBe(250);
  });
  it('exhausted budget stops the recommendation', () => {
    const month = { month: '2026-12', spent: 198, won: 0, expected: 0 };
    expect(budgetState(month, 200).exhausted).toBe(true);
    expect(recommend({ profile: 'small', month, budget: 200, todayDay: 21 })).toBeNull();
  });
  it('the recommendation spreads the budget over the remaining days and keeps max EV', () => {
    const month = { month: '2026-12', spent: 0, won: 0, expected: 0 };
    expect(dailyAllowance(budgetState(month, 200), 21)).toBeCloseTo(200 / 11);
    const r = recommend({ profile: 'small', month, budget: 200, todayDay: 21, rng: seededRng(1) })!;
    expect(r.game).toBe('c3'); expect(r.stake).toBe(10); expect(r.evPerShekel).toBeCloseTo(0.7012, 3);
    expect(r.picks.filter((a) => a.length).length).toBe(3);
    const big = recommend({ profile: 'big', month, budget: 3000, todayDay: 1, rng: seededRng(1) })!;
    expect(big.game).toBe('rav'); expect(big.stake).toBe(25); // rav at 50 ₪ = 50,000 ₪ jackpot → taxed, lower EV
  });
  it('bias mode uses the biased cards', () => {
    const month = { month: '2026-12', spent: 0, won: 0, expected: 0 };
    const r = recommend({ profile: 'small', month, budget: 200, todayDay: 1, biasCards: [null, 7, null, null], rng: seededRng(2) })!;
    expect(r.biased).toBe(true); expect(r.picks[1]).toEqual([7]);
  });
});

describe('Israel time and schedule', () => {
  it('converts winter and summer times', () => {
    expect(new Date(ilToUtc('2026-12-21', '09:00')).toISOString()).toBe('2026-12-21T07:00:00.000Z');
    expect(new Date(ilToUtc('2026-07-01', '09:00')).toISOString()).toBe('2026-07-01T06:00:00.000Z');
    expect(ilParts(Date.parse('2026-12-21T07:00:00Z')).hm).toBe('09:00');
  });
  it('schedule: Friday 3 draws, Saturday night 21:30/23:30', () => {
    const s = slotsAfter(ilToUtc('2026-12-25', '00:00'), 6).map((x) => `${x.date} ${x.hm}`);
    expect(s).toEqual(['2026-12-25 10:00', '2026-12-25 12:00', '2026-12-25 14:00', '2026-12-26 21:30', '2026-12-26 23:30', '2026-12-27 09:00']);
  });
  it('next draw counts slots that passed without a result', () => {
    const last = { no: 54116, date: '2026-12-20', time: '21:00' };
    expect(nextDraw(last, ilToUtc('2026-12-21', '08:00')).no).toBe(54117);
    expect(nextDraw(last, ilToUtc('2026-12-21', '09:05')).no).toBe(54118);
    expect(nextDraw(last, ilToUtc('2026-12-21', '09:05')).hm).toBe('11:00');
  });
});

describe('archive format', () => {
  it('round-trips and appends', () => {
    const draws = [
      { date: '2025-12-31', cards: [1, 2, 3, 4] }, { date: '2026-01-01', cards: [0, 0, 0, 0] }, { date: '2026-01-01', cards: [7, 7, 7, 7] },
    ];
    let ch = buildChunks(draws);
    expect(ch.map((c) => c.days)).toEqual(['2025-12-31:1', '2026-01-01:2']);
    ch[1] = appendToChunk(ch[1], 4, { date: '2026-01-02', cards: [5, 6, 7, 0] });
    const a = decodeArchive(ch);
    expect(a.n).toBe(4); expect([...a.cards.slice(12)]).toEqual([5, 6, 7, 0]);
    expect(a.days).toEqual(['2025-12-31', '2026-01-01', '2026-01-02']);
    expect([...a.dayOfDraw]).toEqual([0, 1, 1, 2]);
  });
});
