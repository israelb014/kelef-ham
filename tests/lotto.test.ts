import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseLottoCsv, parseLottoDrawPage, parseLottoNext, parsePaisTax, lottoRulesFingerprintSource, rolledOver } from '../src/shared/lotto-parse';
import { LOTTO, TIER_P, TOTAL_COMBOS, binom, tierCounts, ticketCost, ticketCombos, validateLotto, lottoPrize, prizeTax, lottoEv, popularity, quietNums, seededRng, randomNums, randomTicket, lottoTests, lottoBias, shareFactor, NEUTRAL_TICKET, type LottoTicket, type LottoModel } from '../src/shared/lotto';
import { TAX } from '../src/shared/rules';
import { sha256 } from '../src/shared/parse';
import { buildLottoArchive, decodeLotto, rollLottoInto, pack, unpack } from '../src/shared/lotto-archive';

const fx = (f: string) => readFileSync(`tests/fixtures/${f}`, 'utf8');
const model = (JSON.parse(readFileSync('archive/lotto/manifest.json', 'utf8')) as { model: LottoModel }).model;

describe('Lotto parsers (real pages)', () => {
  it('reads the official CSV, newest first, including the winner counts', () => {
    const csv = new TextDecoder('windows-1255').decode(readFileSync('tests/fixtures/lotto-head.csv'));
    const d = parseLottoCsv(csv);
    expect(d[0]).toEqual({ no: 3996, date: '2026-12-19', time: null, nums: [9, 15, 25, 26, 28, 35], strong: 1, w1: 0, w1d: 0 });
    expect(d.find((x) => x.no === 3994)?.w1d).toBe(1);
    expect(d.at(-1)).toMatchObject({ no: 6801, date: '1968-09-03' });
    expect(parseLottoCsv(csv, 3994).map((x) => x.no)).toEqual([3996, 3995]);
  });
  it('reads a draw page with both prize tables and the announced prizes', () => {
    const d = parseLottoDrawPage(fx('lotto-draw-3994.html'));
    expect(d).toMatchObject({ no: 3994, date: '2026-12-12', time: '22:59', nums: [12, 13, 30, 32, 34, 37], strong: 1, first: 8_000_000, second: 2_250_000, paid: 21_303_789 });
    expect(d.reg![2]).toEqual({ w: 11, a: 9722 });
    expect(d.reg![7]).toEqual({ w: 51805, a: 15 });
    expect(d.dbl![0]).toEqual({ w: 1, a: 16_000_000 });
    expect(rolledOver(d)).toBe(false);
  });
  it('reads the next draw and its jackpot from the home page', () => {
    const html = fx('lotto-home.html');
    expect(parseLottoNext(html)).toEqual({ no: 3997, first: 8_000_000, firstDouble: 16_000_000, second: 750_000, secondDouble: 1_500_000, closes: '2026-12-22T22:45' });
    const latest = parseLottoDrawPage(html);
    expect(latest).toMatchObject({ no: 3996, nums: [9, 15, 25, 26, 28, 35], strong: 1 });
    expect(latest.reg![1]).toEqual({ w: 1, a: 1_875_000 });
    expect(rolledOver(latest)).toBe(true);
  });
  it('reads the tax constants from the payer page and they match tax.json', () => {
    const t = parsePaisTax(fx('pais-tax.html'))!;
    expect(t).toEqual({ exempt: TAX.exempt, rate: TAX.rate, surtaxFrom: TAX.surtaxFrom, surtaxRate: TAX.surtaxRate, validFrom: TAX.validFrom });
  });
  it('the rules fingerprint in rules-lotto.json matches the saved page', async () => {
    expect(await sha256(lottoRulesFingerprintSource(fx('lotto-howto.html')))).toBe(LOTTO.fingerprint);
  });
});

describe('forms, prices and prizes (rules-lotto.json)', () => {
  const t = (form: LottoTicket['form'], nums: number[], strong: number[], double = false): LottoTicket => ({ form, double, tables: [{ nums, strong }] });
  it('odds and combination counts follow the rules page', () => {
    expect(TOTAL_COMBOS).toBe(LOTTO.odds.firstPerTable);
    expect(TOTAL_COMBOS / 2).toBe(8_136_744); // "1:8,136,744" for a 2-table form
    for (const [k, v] of Object.entries(LOTTO.forms.system.types)) if (v.combos) expect(ticketCombos(t(k as never, Array.from({ length: Array.isArray(v.numbers) ? 6 : v.numbers }, (_, i) => i + 1), [1]))).toBe(v.combos);
    expect(ticketCombos(t('h5', [1, 2, 3, 4, 5, 6, 7], [1, 2, 3, 4, 5]))).toBe(7 * 5);
    expect(TIER_P.reduce((a, b) => a + b, 0)).toBeCloseTo(0.04175, 4); // about 1 table in 24 wins something
    expect(TIER_P[0] * TOTAL_COMBOS).toBeCloseTo(1, 9);
    expect(binom(37, 6)).toBe(2_324_784);
  });
  it('prices: 3 ₪ a table (double 6 ₪), systematic = combinations × price', () => {
    const reg: LottoTicket = { form: 'regular', double: false, tables: [{ nums: [1, 2, 3, 4, 5, 6], strong: [1] }, { nums: [7, 8, 9, 10, 11, 12], strong: [2] }] };
    expect(ticketCost(reg)).toBe(6);
    expect(ticketCost({ ...reg, double: true })).toBe(12);
    expect(ticketCost(t('s8', [1, 2, 3, 4, 5, 6, 7, 8], [3]))).toBe(84);
    expect(ticketCost(t('s65', [1, 2, 3, 4, 5], [3], true))).toBe(192);
    expect(validateLotto({ ...reg, tables: reg.tables.slice(0, 1) })).toMatch(/במספר זוגי/);
    expect(validateLotto({ form: 'regular', double: true, tables: Array.from({ length: 12 }, () => reg.tables[0]) })).toMatch(/2–10/);
    expect(validateLotto(reg)).toBeNull();
  });
  it('wins per form type (regular, 6=5, systematic N, systematic strong)', () => {
    const drawn = [5, 10, 15, 20, 25, 30], strong = 3;
    expect(tierCounts(t('regular', [5, 10, 15, 20, 25, 30], [3]), drawn, strong)).toEqual([1, 0, 0, 0, 0, 0, 0, 0]);
    expect(tierCounts(t('regular', [5, 10, 15, 1, 2, 4], [4]), drawn, strong)).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
    // 6=5 with all five right + strong: the sixth comes from the 32 others → 1 × first, 31 × "5 + strong" (as on the rules page)
    expect(tierCounts(t('s65', [5, 10, 15, 20, 25], [3]), drawn, strong)).toEqual([1, 0, 31, 0, 0, 0, 0, 0]);
    // systematic 8 hitting 6 + strong: 1 first, 12 "5 + strong", 15 "4 + strong" (page: s8 → 1, 12, 15)
    expect(tierCounts(t('s8', [5, 10, 15, 20, 25, 30, 31, 32], [3]), drawn, strong)).toEqual([1, 0, 12, 0, 15, 0, 0, 0]);
    // systematic strong 4 with 6 right: 1 × first, 3 × second
    expect(tierCounts(t('h4', [5, 10, 15, 20, 25, 30], [1, 2, 3, 4]), drawn, strong)).toEqual([1, 3, 0, 0, 0, 0, 0, 0]);
  });
  it('prize of a real draw: amounts from the official table, double pays double, tax per form', () => {
    const d = parseLottoDrawPage(fx('lotto-draw-3994.html'));
    const tk: LottoTicket = { form: 'regular', double: false, tables: [{ nums: [12, 13, 30, 32, 34, 1], strong: [1] }, { nums: [12, 13, 30, 2, 3, 4], strong: [5] }] };
    const p = lottoPrize(tk, d);
    expect(p.tiers).toEqual([{ tier: 3, count: 1, amount: 9722, winners: 11 }, { tier: 8, count: 1, amount: 15, winners: 51805 }]);
    expect(p.gross).toBe(9737); expect(p.net).toBe(9737);
    expect(lottoPrize({ ...tk, double: true }, d).gross).toBe(19444 + 30);
  });
  it('tax from tax.json: exempt, partial, full, surtax', () => {
    expect(prizeTax(TAX.exempt)).toBe(0);
    expect(prizeTax(40_000)).toBeCloseTo(0.35 * (40_000 - (33_840 - (40_000 - 33_840))), 2);
    expect(prizeTax(100_000)).toBe(35_000);
    expect(prizeTax(1_000_000)).toBeCloseTo(350_000 + 0.05 * (1_000_000 - 721_560), 2);
  });
});

describe('EV after tax with shared jackpot', () => {
  it('shareFactor is E[1/(1+X)] for a Poisson number of other winners', () => {
    expect(shareFactor(0)).toBe(1);
    expect(shareFactor(1)).toBeCloseTo(1 - Math.exp(-1), 6);
  });
  it('matches a hand calculation from rules-lotto.json, tax.json and the model', () => {
    const jp = { first: 8_000_000, second: 750_000 };
    const e = lottoEv(NEUTRAL_TICKET, jp, model);
    expect(e.cost).toBe(6);
    const lam = e.sharers.expected;
    const amounts = [jp.first * shareFactor(lam), jp.second * shareFactor(lam * 6), ...model.poolMean];
    const hand = amounts.reduce((s, g, i) => s + 2 * TIER_P[i] * (g - prizeTax(g)), 0) / 6;
    expect(e.ev).toBeCloseTo(hand, 4);
    expect(e.ev).toBeGreaterThan(0.3); expect(e.ev).toBeLessThan(0.6);
    expect(e.evLo).toBeLessThanOrEqual(e.ev); expect(e.evHi).toBeGreaterThanOrEqual(e.ev);
  });
  it('a bigger jackpot means a higher EV; double and systematic forms are priced fairly against regular', () => {
    const a = lottoEv(NEUTRAL_TICKET, { first: 8e6, second: 75e4 }, model).ev, b = lottoEv(NEUTRAL_TICKET, { first: 3e7, second: 75e4 }, model).ev;
    expect(b).toBeGreaterThan(a);
    const dbl = lottoEv({ ...NEUTRAL_TICKET, double: true }, { first: 8e6, second: 75e4 }, model).ev;
    expect(Math.abs(dbl - a)).toBeLessThan(0.02);
  });
  it('model sanity: the volume model is calibrated on real jackpot winners', () => {
    expect(model.n).toBeGreaterThan(1000);
    expect(model.calib.lo).toBeLessThan(1.05); expect(model.calib.hi).toBeGreaterThan(0.75);
    expect(model.alertEv).toBeGreaterThan(0.3);
  });
});

describe('popularity score', () => {
  it('birthday-like and patterned combinations score high, random ones low', () => {
    expect(popularity([1, 2, 3, 4, 5, 6]).score).toBe(100);
    expect(popularity([3, 7, 12, 19, 24, 28]).score).toBeGreaterThanOrEqual(30); // all ≤ 31
    expect(popularity([7, 14, 21, 28, 35, 2]).score).toBeGreaterThanOrEqual(20); // multiples of 7
    expect(popularity([1, 8, 15, 22, 29, 36]).score).toBeGreaterThanOrEqual(35); // a column on the slip + equal gaps
    expect(popularity([4, 13, 22, 27, 33, 36]).score).toBeLessThan(10);
    const rng = seededRng(3);
    const scores = Array.from({ length: 5000 }, () => popularity(randomNums(6, rng)).score).sort((a, b) => a - b);
    expect(scores[2500]).toBeLessThan(20); // median of random combinations
    const dates = Array.from({ length: 2000 }, () => { const pool = Array.from({ length: 31 }, (_, i) => i + 1).sort(() => rng() - 0.5); return popularity(pool.slice(0, 6)).score; });
    expect(dates.reduce((a, b) => a + b, 0) / dates.length).toBeGreaterThan(scores.reduce((a, b) => a + b, 0) / scores.length + 15);
  });
  it('a past winning combination is penalised; the generator keeps only quiet combinations', () => {
    const past = new Set(['9,15,25,26,28,35']);
    expect(popularity([9, 15, 25, 26, 28, 35], past).score).toBeGreaterThan(popularity([9, 15, 25, 26, 28, 35]).score);
    const rng = seededRng(9);
    for (let i = 0; i < 50; i++) { const q = quietNums(rng); expect(q.pop.score).toBeLessThanOrEqual(4); expect(q.nums.some((x) => x > 31)).toBe(true); }
    const tk = randomTicket('regular', false, 2, rng, true);
    expect(validateLotto(tk)).toBeNull();
  });
});

describe('fairness tests and archive', () => {
  it('fair simulated draws pass; a loaded strong number is caught in both halves', () => {
    const rng = seededRng(21);
    const fair = Array.from({ length: 1800 }, () => ({ nums: randomNums(6, rng), strong: 1 + Math.floor(rng() * 7) }));
    expect(lottoBias(fair).active).toBe(false);
    const loaded = fair.map((d) => ({ ...d, strong: rng() < 0.3 ? 7 : d.strong }));
    expect(lottoBias(loaded).active).toBe(true);
    expect(lottoTests(fair)).toHaveLength(4);
  });
  it('packs, rolls and decodes without losing a draw', () => {
    const d = parseLottoDrawPage(fx('lotto-draw-3994.html'));
    expect(unpack(pack(d))).toEqual(d);
    const csv = parseLottoCsv(new TextDecoder('windows-1255').decode(readFileSync('tests/fixtures/lotto-head.csv')));
    const older = csv.filter((x) => x.no < 3990);
    const { files, manifest } = buildLottoArchive(older, 'x');
    const map = new Map(files.map((f) => [f.year, f]));
    const r = rollLottoInto(map, csv.filter((x) => x.no >= 3990), manifest.lastNo, 'y');
    expect(r.added).toBe(csv.filter((x) => x.no >= 3990).length);
    expect(r.manifest!.lastNo).toBe(3996);
    expect(decodeLotto([...map.values()]).length).toBe(csv.length);
  });
});
