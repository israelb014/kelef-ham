// "טופס צל": for every draw (Chance and Lotto) the Worker keeps the ticket the engine recommends, as a virtual ticket.
// It is locked before the sale closes, checked like a real ticket after the draw, and never touches the real money.
// Everything the screen, the pushes and the monthly roll compute lives here, so it is tested once.
import { RULES } from './rules';
import { ticketPrize, type TicketSpec, type Picks } from './ev';
import { lottoPrize, type LottoTicket } from './lotto';
import type { LottoDraw } from './lotto-parse';
import { ilParts } from './time';

export type Lottery = 'chance' | 'lotto';

export interface Shadow {
  id: string;              // "c:<draw no>" | "l:<draw no>"
  lottery: Lottery;
  drawNo: number;
  drawDate: string;        // YYYY-MM-DD (Israel); after the check: the real draw's date
  drawTime: string | null;
  closesAt: number;        // sale close, epoch ms – the shadow was created before it and never changes
  createdAt: number;       // epoch ms
  spec: TicketSpec | LottoTicket;
  cost: number;
  ev: number;              // expected return per ₪ (after tax) when created
  checkedAt: number | null;
  hits: number | null;     // Chance: best hits; Lotto: best tier (0 = none)
  gross: number | null;    // prize before tax
  net: number | null;      // prize after tax (not minus the cost)
}

export const shadowId = (lottery: Lottery, no: number) => `${lottery === 'chance' ? 'c' : 'l'}:${no}`;

// ---------- D1 row <-> Shadow ----------
export interface ShadowRow { id: string; lottery: string; draw_no: number; draw_date: string; draw_time: string | null; closes_at: number; created_at: number; spec: string; cost: number; ev: number; checked_at: number | null; hits: number | null; gross: number | null; net: number | null }
export const fromRow = (r: ShadowRow): Shadow => ({
  id: r.id, lottery: r.lottery as Lottery, drawNo: r.draw_no, drawDate: r.draw_date, drawTime: r.draw_time, closesAt: r.closes_at, createdAt: r.created_at,
  spec: JSON.parse(r.spec), cost: r.cost, ev: r.ev, checkedAt: r.checked_at, hits: r.hits, gross: r.gross, net: r.net,
});

// ---------- the check ----------
export interface ShadowResult { hits: number; gross: number; net: number }
export function checkChanceShadow(spec: TicketSpec, cards: number[]): ShadowResult {
  const pr = ticketPrize({ game: spec.game, picks: spec.picks, stake: spec.stake }, cards);
  return { hits: pr.bestHits, gross: pr.gross, net: pr.net };
}
export function checkLottoShadow(spec: LottoTicket, d: Pick<LottoDraw, 'nums' | 'strong' | 'reg' | 'dbl'>): ShadowResult {
  const pr = lottoPrize(spec, d);
  return { hits: pr.tiers.length ? Math.min(...pr.tiers.map((x) => x.tier)) : 0, gross: pr.gross, net: pr.net };
}

// ---------- same ticket? ("שיחקתי בו") ----------
const sortN = (a: number[]) => [...a].sort((x, y) => x - y);
const chanceKey = (t: Pick<TicketSpec, 'game' | 'picks' | 'stake'>) => JSON.stringify([t.game, Number(t.stake), t.picks.map(sortN)]);
const lottoKey = (t: LottoTicket) => JSON.stringify([t.form, !!t.double, t.tables.map((tb) => [sortN(tb.nums), sortN(tb.strong)]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))]);
export function sameTicket(lottery: Lottery, a: TicketSpec | LottoTicket, b: TicketSpec | LottoTicket): boolean {
  return lottery === 'chance' ? chanceKey(a as TicketSpec) === chanceKey(b as TicketSpec) : lottoKey(a as LottoTicket) === lottoKey(b as LottoTicket);
}

export interface RealTicket { id: number; lottery?: string; created_at: string; cost: number; ev: number; draws: number; first_no: number; picks: unknown; game?: string; stake?: number }
export interface RealResult { ticket_id: number; draw_no: number; draw_date: string; net: number }

/** The real ticket that is identical to the shadow and covers the same draw (or null). */
export function playedTicket(s: Pick<Shadow, 'lottery' | 'drawNo' | 'spec'>, tickets: RealTicket[]): RealTicket | null {
  for (const t of tickets) {
    if ((t.lottery ?? 'chance') !== s.lottery) continue;
    if (!(t.first_no <= s.drawNo && s.drawNo < t.first_no + t.draws)) continue;
    const spec = s.lottery === 'chance' ? { game: t.game, picks: t.picks, stake: t.stake } as TicketSpec : (t.picks as LottoTicket);
    if (sameTicket(s.lottery, s.spec, spec)) return t;
  }
  return null;
}

// ---------- texts ----------
const money = (x: number) => `${(Math.round(x * 100) / 100).toLocaleString('he-IL', { maximumFractionDigits: 2 })} ₪`;
export const signed = (x: number) => `${x >= 0 ? '+' : '−'}${money(Math.abs(x))}`;
export function chancePicksText(p: Picks): string {
  return p.map((a, s) => (a.length ? `${RULES.deck.suits[s].symbol}${a.map((c) => RULES.deck.cards[c]).join('/')}` : '')).filter(Boolean).join(' ');
}
export const lottoTablesText = (t: LottoTicket) => t.tables.map((tb) => `${tb.nums.join(' ')} | ${tb.strong.join(',')}`).join(' · ');
export const shadowTicketText = (s: Pick<Shadow, 'lottery' | 'spec'>) => (s.lottery === 'chance' ? chancePicksText((s.spec as TicketSpec).picks) : lottoTablesText(s.spec as LottoTicket));

/** The extra line of the quiet draw push. */
export function shadowPushLine(s: Pick<Shadow, 'lottery' | 'spec' | 'cost'>, r: ShadowResult): string {
  if (r.gross > 0) return `טופס הצל: זכה ${money(r.gross)} (${signed(r.net - s.cost)} נטו)`;
  return `טופס הצל: ${shadowTicketText(s)} – לא זכה (−${money(s.cost)})`;
}
export const BIG_WIN = 1000;
export const bigWinTitle = (gross: number) => `👻 טופס הצל זכה ${money(gross)} – לא שיחקת בו`;

/** The line of the 21:30 summary. */
export function summaryLine(today: { n: number; net: number }, cumulative: number): string {
  return `טופס הצל היום: ${today.n} טפסים, נטו ${signed(today.net)}. מצטבר: ${signed(cumulative)}`;
}

// ---------- totals and the comparison chart ----------
export interface ShadowTotals { n: number; checked: number; pending: number; spent: number; won: number; gross: number; net: number; expected: number; returnPct: number | null }
export const EMPTY_TOTALS: ShadowTotals = { n: 0, checked: 0, pending: 0, spent: 0, won: 0, gross: 0, net: 0, expected: 0, returnPct: null };
const r2 = (x: number) => Math.round(x * 100) / 100;

/** Only checked shadows count as money (a pending one has no result yet). expected = theoretical net (cost × (ev − 1)). */
export function totals(list: Shadow[]): ShadowTotals {
  let checked = 0, spent = 0, won = 0, gross = 0, expected = 0;
  for (const s of list) {
    if (s.checkedAt === null) continue;
    checked++; spent += s.cost; won += s.net ?? 0; gross += s.gross ?? 0; expected += s.cost * (s.ev - 1);
  }
  return { n: list.length, checked, pending: list.length - checked, spent: r2(spent), won: r2(won), gross: r2(gross), net: r2(won - spent), expected: r2(expected), returnPct: spent > 0 ? won / spent : null };
}
/** Adds archive totals (per game, from the static manifest) to D1 totals. */
export function addTotals(a: ShadowTotals, b: ShadowTotals): ShadowTotals {
  const spent = r2(a.spent + b.spent), won = r2(a.won + b.won);
  return { n: a.n + b.n, checked: a.checked + b.checked, pending: a.pending + b.pending, spent, won, gross: r2(a.gross + b.gross), net: r2(won - spent), expected: r2(a.expected + b.expected), returnPct: spent > 0 ? won / spent : null };
}

/** View filter of "תתחיל מהיום": the data stays, the screen only counts draws from `since` (YYYY-MM-DD) on. */
export const sinceFilter = <T extends { drawDate: string }>(list: T[], since: string | null) => (since ? list.filter((s) => s.drawDate >= since) : list);

export interface SeriesPoint { date: string; shadow: number; ev: number; real: number }
/** Cumulative net per day: shadow tickets, their theoretical EV, and my real tickets of the same game. */
export function series(shadows: Shadow[], lottery: Lottery, real: { tickets: RealTicket[]; results: RealResult[] }, since: string | null = null): SeriesPoint[] {
  const day = new Map<string, { shadow: number; ev: number; real: number }>();
  const at = (d: string) => { let v = day.get(d); if (!v) { v = { shadow: 0, ev: 0, real: 0 }; day.set(d, v); } return v; };
  const ok = (d: string) => !since || d >= since;
  for (const s of shadows) {
    if (s.lottery !== lottery || s.checkedAt === null || !ok(s.drawDate)) continue;
    const v = at(s.drawDate);
    v.shadow += (s.net ?? 0) - s.cost;
    v.ev += s.cost * (s.ev - 1);
  }
  const mine = new Map(real.tickets.filter((t) => (t.lottery ?? 'chance') === lottery).map((t) => [t.id, t]));
  for (const t of mine.values()) { const d = ilParts(Date.parse(t.created_at)).date; if (ok(d)) at(d).real -= t.cost; }
  for (const r of real.results) { if (mine.has(r.ticket_id) && ok(r.draw_date)) at(r.draw_date).real += r.net; }
  const out: SeriesPoint[] = [];
  let cs = 0, ce = 0, cr = 0;
  for (const d of [...day.keys()].sort()) {
    const v = day.get(d)!;
    cs += v.shadow; ce += v.ev; cr += v.real;
    out.push({ date: d, shadow: r2(cs), ev: r2(ce), real: r2(cr) });
  }
  return out;
}

// ---------- static archive (archive/shadow/) ----------
export interface ShadowYearFile { year: number; shadows: Shadow[] }
export interface ShadowManifest {
  version: 1;
  until: string;     // shadows with drawDate < until that were checked by rolledAt are in the archive
  rolledAt: number;  // epoch ms (taken before the roll read the Worker)
  total: number;
  years: { year: number; file: string; n: number }[];
  totals: Record<Lottery, ShadowTotals>;
}
export const EMPTY_SHADOW_MANIFEST: ShadowManifest = { version: 1, until: '', rolledAt: 0, total: 0, years: [], totals: { chance: EMPTY_TOTALS, lotto: EMPTY_TOTALS } };

/** True when the static archive already holds this shadow (the Worker then deletes it from D1, and never counts it twice). */
export const inArchive = (s: Pick<Shadow, 'drawDate' | 'checkedAt'>, m: Pick<ShadowManifest, 'until' | 'rolledAt'>) =>
  !!m.until && s.drawDate < m.until && s.checkedAt !== null && s.checkedAt <= m.rolledAt;

/** Monthly roll: checked shadows before `until` go into the year files (by id, so a second run adds nothing). */
export function rollShadows(m: ShadowManifest, files: Map<number, ShadowYearFile>, recent: Shadow[], until: string, rolledAt: number) {
  const eff = m.until && m.until > until ? m.until : until; // never moves back
  const known = new Set([...files.values()].flatMap((f) => f.shadows.map((s) => s.id)));
  const fresh = recent.filter((s) => s.checkedAt !== null && s.checkedAt <= rolledAt && s.drawDate < eff && !known.has(s.id));
  const changed = new Set<number>();
  for (const s of fresh) {
    const y = Number(s.drawDate.slice(0, 4));
    const f = files.get(y) ?? { year: y, shadows: [] };
    f.shadows.push(s);
    f.shadows.sort((a, b) => a.drawDate.localeCompare(b.drawDate) || a.closesAt - b.closesAt);
    files.set(y, f);
    changed.add(y);
  }
  const all = [...files.values()].flatMap((f) => f.shadows);
  const manifest: ShadowManifest = {
    version: 1, until: eff, rolledAt, total: all.length,
    years: [...files.values()].sort((a, b) => a.year - b.year).map((f) => ({ year: f.year, file: `${f.year}.json`, n: f.shadows.length })),
    totals: { chance: totals(all.filter((s) => s.lottery === 'chance')), lotto: totals(all.filter((s) => s.lottery === 'lotto')) },
  };
  return { added: fresh.length, manifest, changed: [...changed].map((y) => files.get(y)!) };
}
