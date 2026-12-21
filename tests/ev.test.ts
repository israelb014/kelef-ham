import { describe, it, expect } from 'vitest';
import { RULES, GAME_IDS } from '../src/shared/rules';
import { evTable, evForTicket, hitProb, prizeTax, ticketPrize, ticketCost, validateTicket, bestForProfile, samplePicks } from '../src/shared/ev';

// Independent EV from rules.json by the binomial formula (no tax: stake 5 keeps every prize under the exemption, except c4 top)
function evNoTax(game: keyof typeof RULES.games) {
  const g = RULES.games[game];
  let e = 0;
  for (let h = 0; h <= g.suits; h++) e += hitProb(g.suits, h) * (g.prizes[String(h)] ?? 0);
  return e;
}

describe('rules.json', () => {
  it('deck is 7..A in 4 suits', () => {
    expect(RULES.deck.cards).toEqual(['7', '8', '9', '10', 'J', 'Q', 'K', 'A']);
    expect(RULES.deck.suits.map((s) => s.symbol)).toEqual(['♠', '♥', '♦', '♣']);
  });
  it('odds match the published table (1:8, 1:64, 1:512, 1:4,096; any prize 1:2.4/3.03/4.27)', () => {
    expect(1 / hitProb(1, 1)).toBeCloseTo(8);
    expect(1 / hitProb(2, 2)).toBeCloseTo(64);
    expect(1 / hitProb(3, 3)).toBeCloseTo(512);
    expect(1 / hitProb(4, 4)).toBeCloseTo(4096);
    expect(1 / (1 - hitProb(4, 0))).toBeCloseTo(2.42, 2);
    expect(1 / (1 - hitProb(3, 0))).toBeCloseTo(3.03, 2);
    expect(1 / (1 - hitProb(2, 0))).toBeCloseTo(4.27, 2);
    expect(1 / hitProb(4, 3)).toBeCloseTo(146.29, 1); // "הסיכוי לפרס השני 1 ל־146.29"
  });
});

describe('EV per form', () => {
  it('matches a hand calculation for every game (stake 5, no tax except c4 jackpot)', () => {
    expect(evNoTax('c1')).toBeCloseTo(0.625, 6);
    expect(evNoTax('c2')).toBeCloseTo(30 / 64 + (14 / 64) * 0.5, 6);
    expect(evNoTax('c3')).toBeCloseTo(300 / 512 + (21 / 512) * 0.7 + (147 / 512) * 0.3, 6);
    expect(evNoTax('rav')).toBeCloseTo((1000 + 28 * 20 + 294 * 2 + 1372 * 0.5) / 4096, 6);
    for (const g of GAME_IDS) {
      const r = evForTicket({ game: g, picks: samplePicks(g), stake: 5 });
      expect(r.evGross).toBeCloseTo(evNoTax(g), 9);
    }
  });
  it('c4 at 5 ₪: jackpot 10,000 ₪ is under the exemption, so net = gross', () => {
    const r = evForTicket({ game: 'c4', picks: samplePicks('c4'), stake: 5 });
    expect(r.ev).toBeCloseTo(r.evGross, 12);
  });
  it('tax lowers EV at high stakes (c4 at 25 ₪: 50,000 ₪ jackpot is partly taxed)', () => {
    const lo = evForTicket({ game: 'c4', picks: samplePicks('c4'), stake: 5 }).ev;
    const hi = evForTicket({ game: 'c4', picks: samplePicks('c4'), stake: 25 }).ev;
    expect(hi).toBeLessThan(lo);
    const net50k = 50000 - prizeTax(50000);
    expect(net50k).toBeCloseTo(50000 - 0.35 * (50000 - 33840) * 2, 6);
    expect(hi).toBeCloseTo(lo - (2000 - net50k / 25) / 4096, 9);
  });
  it('tax calculator matches pais.co.il formula', () => {
    expect(prizeTax(33840)).toBe(0);
    expect(prizeTax(40000)).toBeCloseTo(0.35 * 6160 * 2);
    expect(prizeTax(100000)).toBeCloseTo(35000);
    expect(prizeTax(1000000)).toBeCloseTo(350000 + (1000000 - 721560) * 0.05);
  });
  it('systematic: EV per ₪ equals regular when no tax applies; variance differs', () => {
    const reg = evForTicket({ game: 'c3', picks: samplePicks('c3'), stake: 5 });
    const sys = evForTicket({ game: 'c3', picks: [[0, 1, 2, 3], [0, 1], [5], []], stake: 5 });
    expect(sys.cost).toBe(40);
    expect(sys.ev).toBeCloseTo(reg.ev, 9);
    expect(sys.sd).not.toBeCloseTo(reg.sd, 3);
  });
  it('table is sorted by EV and covers every game × stake', () => {
    const t = evTable();
    for (let i = 1; i < t.length; i++) expect(t[i - 1].evPerShekel).toBeGreaterThanOrEqual(t[i].evPerShekel - 1e-12);
    expect(t.filter((r) => r.form === 'regular').length).toBe(5 * 8);
    expect(t[0].game).toBe('c3'); // 70.1% – the best published form
    expect(t[0].evPerShekel).toBeCloseTo(0.7012, 3);
  });
  it('profiles pick the best EV inside the profile', () => {
    expect(bestForProfile('small')!.game).toBe('c3');
    expect(bestForProfile('big')!.game).toBe('rav');
    expect(bestForProfile('small', 5)!.stake).toBe(5);
  });
});

describe('win calculation', () => {
  const drawn = [7, 2, 4, 0]; // ♠A ♥9 ♦J ♣7
  it('c4 all four = 2000×', () => {
    expect(ticketPrize({ game: 'c4', picks: [[7], [2], [4], [0]], stake: 5 }, drawn).gross).toBe(10000);
  });
  it('c4 three hits = 0.8×, rav three hits = 20×', () => {
    expect(ticketPrize({ game: 'c4', picks: [[7], [2], [4], [1]], stake: 10 }, drawn).gross).toBe(8);
    expect(ticketPrize({ game: 'rav', picks: [[7], [2], [4], [1]], stake: 10 }, drawn).gross).toBe(200);
  });
  it('c1 hit = 5×, miss = 0', () => {
    expect(ticketPrize({ game: 'c1', picks: [[], [2], [], []], stake: 5 }, drawn).gross).toBe(25);
    expect(ticketPrize({ game: 'c1', picks: [[], [3], [], []], stake: 5 }, drawn).gross).toBe(0);
  });
  it('systematic sums every combination (c2 ♠{A,K} ♥{9,8}: combos 4 → 30 + 0.5 + 0.5 + 0)', () => {
    const r = ticketPrize({ game: 'c2', picks: [[7, 6], [2, 1], [], []], stake: 5 }, drawn);
    expect(r.byHits).toEqual([1, 2, 1]);
    expect(r.gross).toBe(5 * 30 + 2 * 5 * 0.5);
  });
  it('big prize is taxed (c4 at 500 ₪ = 1,000,000 ₪)', () => {
    const r = ticketPrize({ game: 'c4', picks: [[7], [2], [4], [0]], stake: 500 }, drawn);
    expect(r.gross).toBe(1_000_000);
    expect(r.net).toBeCloseTo(1_000_000 - prizeTax(1_000_000), 2);
  });
  it('validation and cost', () => {
    expect(validateTicket({ game: 'c3', picks: [[1], [2], [], [3]], stake: 70, draws: 1 })).toBeNull();
    expect(validateTicket({ game: 'c3', picks: [[1], [2], [], []], stake: 5, draws: 1 })).toMatch(/3 סדרות/);
    expect(validateTicket({ game: 'c2', picks: [[1, 2], [2], [], []], stake: 25, draws: 1 })).toMatch(/שיטתי/);
    expect(validateTicket({ game: 'c4', picks: [[1], [2], [3], [4]], stake: 5, draws: 6 })).toMatch(/הגרלות/);
    expect(ticketCost({ game: 'c2', picks: [[1, 2, 3], [2, 4], [], []], stake: 10, draws: 3 })).toBe(6 * 10 * 3);
  });
});
