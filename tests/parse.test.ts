import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseCsv, parsePaisPage, parsePaisResults, rulesFingerprint, pagePrizeTable, findPromos } from '../src/shared/parse';
import { RULES } from '../src/shared/rules';

const fx = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');

describe('official CSV', () => {
  const d = parseCsv(fx('chance-head.csv'));
  it('reads draws newest first with suits mapped to ♠♥♦♣', () => {
    // 20/12/2026,54116,A,J,K,8  = תלתן A, יהלום J, לב K, עלה 8
    expect(d[0]).toEqual({ no: 54116, date: '2026-12-20', time: null, cards: [1, 6, 4, 7] });
    expect(d.at(-1)).toEqual({ no: 1, date: '1994-03-09', time: null, cards: [2, 7, 2, 7] }); // A,9,A,9 = ♣A ♦9 ♥A ♠9
  });
  it('stops at a known draw number', () => {
    expect(parseCsv(fx('chance-head.csv'), 54114).map((x) => x.no)).toEqual([54116, 54115]);
  });
});

describe('pais.co.il results page', () => {
  it('reads the latest draw from JSON-LD', () => {
    const r = parsePaisPage(fx('pais-chance.html'));
    expect(r.latest).toEqual({ no: 54116, date: '2026-12-20', time: '21:00', cards: [1, 6, 4, 7] });
    expect(r.next?.no).toBe(54117);
  });
});

describe('paisresults.co.il backup page', () => {
  it('reads the list of draws and agrees with the official source', () => {
    const r = parsePaisResults(fx('paisresults-chance.html'));
    expect(r.length).toBeGreaterThanOrEqual(5);
    expect(r[0]).toEqual({ no: 54116, date: '2026-12-20', time: '21:00', cards: [1, 6, 4, 7] });
    const csv = parseCsv(fx('chance-head.csv'));
    for (const x of r) {
      const c = csv.find((y) => y.no === x.no);
      if (c) expect(c.cards).toEqual(x.cards);
    }
  });
});

describe('rules page', () => {
  it('prize table on the page equals rules.json', () => {
    const t = pagePrizeTable(fx('pais-how-to-play.html'));
    for (const [g, p] of Object.entries(RULES.games)) expect(t[g]).toEqual(p.prizes);
  });
  it('fingerprint is stable and stored in rules.json', async () => {
    expect(await rulesFingerprint(fx('pais-how-to-play.html'))).toBe(RULES.fingerprint);
  });
  it('fingerprint changes when a prize changes', async () => {
    const changed = fx('pais-how-to-play.html').replace('{ hits: 4, multiplier: 2000 }', '{ hits: 4, multiplier: 1500 }');
    expect(await rulesFingerprint(changed)).not.toBe(RULES.fingerprint);
  });
});

describe('promotion scanner', () => {
  it('finds nothing on the regular pages', async () => {
    expect(await findPromos(fx('pais-chance.html'))).toEqual([]);
    expect(await findPromos(fx('pais-how-to-play.html'))).toEqual([]);
  });
  it('finds a double-prize promotion and its factor', async () => {
    const html = fx('pais-chance.html').replace('<body', '<body><div class="banner">מבצע! בכל הגרלות הצ\'אנס היום הפרסים כפולים – פרס כפול על כל זכייה.</div');
    const p = await findPromos(html);
    expect(p.length).toBe(1);
    expect(p[0].factor).toBe(2);
  });
});
