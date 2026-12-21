// "טופס צל" in the Worker: one D1 row per shadow ticket. Created once, before the sale closes (also when no morning
// push was sent and when the budget is used up – it never touches the real money), checked after the draw by one
// UPDATE of the same row. The lock is in the schema too (CHECK created_at < closes_at, trigger shadow_lock).
import { type AppEnv, getMeta, push } from './common';
import { LOTTO, lottoEv, randomTicket, cryptoRng, type LottoTicket } from '../shared/lotto';
import type { LottoDraw } from '../shared/lotto-parse';
import type { TicketSpec } from '../shared/ev';
import { ilParts, ilToUtc } from '../shared/time';
import {
  shadowId, fromRow, checkChanceShadow, checkLottoShadow, shadowPushLine, bigWinTitle, BIG_WIN, playedTicket,
  totals, addTotals, inArchive, summaryLine, shadowTicketText, EMPTY_SHADOW_MANIFEST, type Shadow, type ShadowRow, type ShadowManifest, type Lottery, type ShadowResult,
} from '../shared/shadow';
import { getLottoManifest, type LottoNextState } from './lotto';

/** Sales must still be open this long after the insert (a cron run may be a little late). */
export const LOCK_MARGIN_MS = 60e3;

export async function getShadowManifest(env: AppEnv): Promise<ShadowManifest> {
  const r = await fetch(`${env.ARCHIVE_URL}shadow/manifest.json`, { cf: { cacheTtl: 600, cacheEverything: true } } as RequestInit);
  if (r.status === 404) return EMPTY_SHADOW_MANIFEST;
  if (!r.ok) throw new Error(`shadow manifest → HTTP ${r.status}`);
  return r.json();
}

export async function recentShadows(env: AppEnv): Promise<Shadow[]> {
  const { results } = await env.DB.prepare('SELECT * FROM shadow ORDER BY closes_at DESC').all<ShadowRow>();
  return results.map(fromRow);
}

export async function existingIds(env: AppEnv, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const { results } = await env.DB.prepare(`SELECT id FROM shadow WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all<{ id: string }>();
  return new Set(results.map((r) => r.id));
}

export async function getShadow(env: AppEnv, lottery: Lottery, no: number): Promise<Shadow | null> {
  const r = await env.DB.prepare('SELECT * FROM shadow WHERE id = ?').bind(shadowId(lottery, no)).first<ShadowRow>();
  return r ? fromRow(r) : null;
}

/** 1 row written. Refused (by the code, and by the CHECK in the table) once the sale is about to close. */
export async function insertShadow(env: AppEnv, s: Omit<Shadow, 'id' | 'createdAt' | 'checkedAt' | 'hits' | 'gross' | 'net'>, now = Date.now()): Promise<boolean> {
  if (now + LOCK_MARGIN_MS >= s.closesAt) return false;
  const r = await env.DB.prepare('INSERT OR IGNORE INTO shadow (id, lottery, draw_no, draw_date, draw_time, closes_at, created_at, spec, cost, ev) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(shadowId(s.lottery, s.drawNo), s.lottery, s.drawNo, s.drawDate, s.drawTime, s.closesAt, now, JSON.stringify(s.spec), s.cost, s.ev).run();
  return (r.meta.changes ?? 0) > 0;
}

/** The sale close of a Lotto draw: the time on the Lotto page, never later than rules-lotto.json's salesClose that day. */
export function lottoClosesAt(next: Pick<LottoNextState, 'closes'>): { date: string; at: number } | null {
  if (!next.closes) return null;
  const date = next.closes.slice(0, 10);
  const site = ilToUtc(date, next.closes.slice(11, 16));
  return { date, at: Math.min(site, ilToUtc(date, LOTTO.schedule.salesClose)) };
}

/** The next Lotto draw's shadow: the engine's form for the profile (2 tables, quiet numbers), independent of the budget. */
export async function ensureLottoShadow(env: AppEnv, profile: 'small' | 'big', now = Date.now()) {
  const next = await getMeta<LottoNextState | null>(env, 'lotto_next', null);
  const close = next ? lottoClosesAt(next) : null;
  if (!next || !close || now + LOCK_MARGIN_MS >= close.at) return { lotto: null };
  if ((await existingIds(env, [shadowId('lotto', next.no)])).size) return { lotto: null };
  const m = await getLottoManifest(env);
  const ticket = randomTicket('regular', profile === 'big', 2, cryptoRng, true);
  const ev = lottoEv(ticket, { first: next.first, second: next.second }, m.model);
  const ok = await insertShadow(env, { lottery: 'lotto', drawNo: next.no, drawDate: close.date, drawTime: LOTTO.schedule.byWeekday[String(new Date(`${close.date}T12:00:00Z`).getUTCDay())] ?? '23:00', closesAt: close.at, spec: ticket, cost: ev.cost, ev: ev.ev }, now);
  return { lotto: ok ? next.no : null };
}

interface RealRow { id: number; lottery: string; created_at: string; cost: number; ev: number; draws: number; first_no: number; picks: string; game: string; stake: number }
async function realFor(env: AppEnv, lottery: Lottery, no: number) {
  const { results } = await env.DB.prepare('SELECT id, lottery, created_at, cost, ev, draws, first_no, picks, game, stake FROM tickets WHERE lottery = ?1 AND first_no <= ?2 AND first_no + draws > ?2').bind(lottery, no).all<RealRow>();
  return results.map((t) => ({ ...t, picks: JSON.parse(t.picks) }));
}

/** After a draw: checks the shadow (1 UPDATE), returns the push line. A win above 1,000 ₪ gets its own push. */
async function finishCheck(env: AppEnv, s: Shadow, r: ShadowResult, d: { date: string; time: string | null }): Promise<string> {
  await env.DB.prepare('UPDATE shadow SET checked_at = ?, hits = ?, gross = ?, net = ?, draw_date = ?, draw_time = ? WHERE id = ? AND checked_at IS NULL')
    .bind(Date.now(), r.hits, r.gross, r.net, d.date, d.time, s.id).run();
  if (r.gross > BIG_WIN && !playedTicket(s, await realFor(env, s.lottery, s.drawNo))) {
    await push(env, 'shadow-win', {
      title: bigWinTitle(r.gross),
      message: `${s.lottery === 'chance' ? "צ'אנס" : 'לוטו'} ${s.drawNo}: ${shadowTicketText(s)}\nבזכות טופס הצל אפשר לראות מה קרה – זה לא כסף אמיתי, והסיכוי לא השתנה.`,
      priority: 3, tags: ['ghost'],
    });
  }
  return shadowPushLine(s, r);
}

export async function checkChance(env: AppEnv, d: { no: number; date: string; time: string | null; cards: number[] }): Promise<string | null> {
  const s = await getShadow(env, 'chance', d.no);
  if (!s || s.checkedAt !== null) return null;
  return finishCheck(env, s, checkChanceShadow(s.spec as TicketSpec, d.cards), d);
}

export async function checkLotto(env: AppEnv, d: LottoDraw): Promise<string | null> {
  const s = await getShadow(env, 'lotto', d.no);
  if (!s || s.checkedAt !== null) return null;
  return finishCheck(env, s, checkLottoShadow(s.spec as LottoTicket, d), { date: d.date, time: d.time });
}

/** The summary line: shadows checked today, and the total since the first shadow (static archive + D1, never twice). */
export async function shadowSummary(env: AppEnv, now = Date.now()) {
  const today = ilParts(now).date;
  const m = await getShadowManifest(env);
  const live = (await recentShadows(env)).filter((s) => !inArchive(s, m));
  const t = live.filter((s) => s.checkedAt !== null && ilParts(s.checkedAt).date === today);
  const todayTot = totals(t);
  const all = addTotals(addTotals(m.totals.chance, m.totals.lotto), totals(live));
  return { today: todayTot, all, line: summaryLine({ n: todayTot.checked, net: todayTot.net }, all.net) };
}

/** Deletes shadows that the live static archive already holds. */
export async function pruneShadows(env: AppEnv) {
  const m = await getShadowManifest(env);
  if (!m.until) return { deleted: 0 };
  const r = await env.DB.prepare('DELETE FROM shadow WHERE draw_date < ? AND checked_at IS NOT NULL AND checked_at <= ?').bind(m.until, m.rolledAt).run();
  return { deleted: r.meta.changes ?? 0, until: m.until };
}

/** The morning push and the app reuse the shadow's numbers when the form is the same, so "שיחקתי בו" can match. */
export async function shadowPicksFor(env: AppEnv, lottery: Lottery, no: number, like: TicketSpec | LottoTicket): Promise<TicketSpec | LottoTicket | null> {
  const s = await getShadow(env, lottery, no);
  if (!s) return null;
  if (lottery === 'chance') {
    const a = s.spec as TicketSpec, b = like as TicketSpec;
    return a.game === b.game && a.stake === b.stake ? a : null;
  }
  const a = s.spec as LottoTicket, b = like as LottoTicket;
  return a.form === b.form && a.double === b.double && a.tables.length === b.tables.length ? a : null;
}
