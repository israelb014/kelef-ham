// קלף חם – Worker: public draw data, personal data behind the code, cron jobs and ntfy pushes.
import { RULES, drawText, type GameId } from '../shared/rules';
import { evForTicket, evTable, ticketCost, ticketPrize, validateTicket, bestForProfile, PROFILES, type Picks, type Profile, type TicketSpec } from '../shared/ev';
import { parseCsv, parsePaisPage, parsePaisResults, rulesFingerprint, pagePrizeTable, findPromos, type ParsedDraw } from '../shared/parse';
import { decodeArchive, type Manifest, type YearFile } from '../shared/archive';
import { Db } from './db';
import { type Env, type AppEnv, CORS, json, err, fetchText, getMeta, setMeta, randomToken, push, fmtMoney } from './common';
export type { Env, AppEnv };
import { ensureSchema, QUIET_UNTIL } from './bootstrap';
import { jobLotto, lottoRec, lottoRecLines, createLottoTicket, jobLottoRules, pruneLotto, lottoPublic, recentLotto, type LottoRec } from './lotto';
import type { LottoTicket } from '../shared/lotto';
import { aggregate, decideBias, splitForBias, runTests, type BiasDecision } from '../shared/stats';
import { budgetState, type MonthMoney } from '../shared/money';
import { recommend, type Recommendation } from '../shared/strategy';
import { ilParts, nextDraw, heSlot, slotsAfter } from '../shared/time';
import { checkChance, ensureLottoShadow, existingIds, insertShadow, shadowSummary, pruneShadows, recentShadows, shadowPicksFor, getShadowManifest, LOCK_MARGIN_MS } from './shadow';
import { shadowId } from '../shared/shadow';

const PAIS_RESULTS = 'https://www.pais.co.il/chance/';
const PAIS_HOME = 'https://www.pais.co.il/';
const PAIS_BACKUP = 'https://www.paisresults.co.il/index.php?t=chance';
const DEFAULT_BUDGET = 200;
const TOKEN_TTL_MS = 24 * 3600e3;

// ---------------- helpers ----------------
function timingSafeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a), eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}

async function authorized(req: Request, env: AppEnv): Promise<Response | null> {
  const ip = req.headers.get('cf-connecting-ip') ?? 'unknown';
  const since = Date.now() - 3600e3;
  const fails = await env.DB.prepare('SELECT COUNT(*) AS n FROM auth_fails WHERE ip = ? AND at > ?').bind(ip, since).first<{ n: number }>();
  if ((fails?.n ?? 0) >= 10) return err('יותר מדי ניסיונות. נסו שוב בעוד שעה.', 429);
  const code = (req.headers.get('x-kh-code') ?? '').trim().toUpperCase();
  if (env.PERSONAL_CODE && code && timingSafeEqual(code, env.PERSONAL_CODE.trim().toUpperCase())) return null;
  if (env.DB.nonEssentialAllowed) {
    await env.DB.prepare('INSERT INTO auth_fails (ip, at) VALUES (?, ?)').bind(ip, Date.now()).run();
    await env.DB.prepare('DELETE FROM auth_fails WHERE at < ?').bind(since).run();
  }
  return err('קוד אישי שגוי', 401);
}

// ---------------- draws ----------------
interface DrawRow { no: number; date: string; time: string | null; s: number; h: number; d: number; c: number }
const rowCards = (r: DrawRow) => [r.s, r.h, r.d, r.c];
const rowDraw = (r: DrawRow): ParsedDraw => ({ no: r.no, date: r.date, time: r.time, cards: rowCards(r) });

/** The static archive's manifest (GitHub Pages). Cached at the edge for 10 minutes. */
async function getManifest(env: AppEnv): Promise<Manifest> {
  const r = await fetch(`${env.ARCHIVE_URL}manifest.json`, { cf: { cacheTtl: 600, cacheEverything: true } } as RequestInit);
  if (!r.ok) throw new Error(`manifest → HTTP ${r.status}`);
  return r.json();
}

/** Draws kept in D1 = only those newer than the static archive (normally less than a month). */
async function recentDraws(env: AppEnv, limit = 2000): Promise<ParsedDraw[]> {
  const { results } = await env.DB.prepare('SELECT * FROM draws ORDER BY no DESC LIMIT ?').bind(limit).all<DrawRow>();
  return results.map(rowDraw);
}

/** Latest known draw: D1 first, else the end of the static archive. */
async function lastKnown(env: AppEnv): Promise<ParsedDraw> {
  const row = await env.DB.prepare('SELECT * FROM draws ORDER BY no DESC LIMIT 1').first<DrawRow>();
  const m = await getManifest(env);
  if (row && row.no >= m.lastNo) return rowDraw(row);
  return m.tail[0];
}

/** One row per draw, four card columns, no secondary index → exactly 1 row written. */
async function insertDraw(env: AppEnv, d: ParsedDraw, source: string) {
  await env.DB.prepare('INSERT OR IGNORE INTO draws (no, date, time, s, h, d, c, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(d.no, d.date, d.time, ...d.cards, source).run();
}

/** quiet: no per-draw pushes. strict: a gap that can't be filled from the CSV is an error (nothing is stored). */
async function jobDraws(env: AppEnv, opts: { quiet?: boolean; strict?: boolean } = {}): Promise<{ added: number[]; source: string }> {
  let parsed: ParsedDraw[] = [];
  let source = 'pais';
  const errors: string[] = [];
  try {
    parsed = [parsePaisPage(await fetchText(PAIS_RESULTS)).latest];
  } catch (e) {
    errors.push(String(e));
    try { parsed = parsePaisResults(await fetchText(PAIS_BACKUP)); source = 'paisresults'; } catch (e2) { errors.push(String(e2)); }
  }
  if (!parsed.length) throw new Error(errors.join(' | '));
  const last = await lastKnown(env);
  let fresh = parsed.filter((d) => d.no > last.no).sort((a, b) => a.no - b.no);
  if (fresh.length && fresh[0].no > last.no + 1) {
    // a gap: fill it from the official CSV (newest first, stop at the last stored number)
    try {
      const csv = parseCsv(await fetchText(RULES.source.archiveCsv, 30000), last.no);
      const byNo = new Map(csv.map((d) => [d.no, d]));
      for (const d of fresh) byNo.set(d.no, d); // page data has the time
      fresh = [...byNo.values()].sort((a, b) => a.no - b.no);
      source += '+csv';
    } catch (e) {
      if (opts.strict) throw new Error(`gap fill: ${e}`);
      errors.push(`gap fill: ${e}`);
    }
  }
  const added: number[] = [];
  for (const d of fresh) {
    await insertDraw(env, d, source);
    added.push(d.no);
  }
  for (const [i, d] of fresh.entries()) {
    const results = await checkTickets(env, d);
    const shadow = await checkChance(env, d);
    if (!opts.quiet && i >= fresh.length - 3) await pushDraw(env, d, results, shadow);
  }
  return { added, source };
}

async function pushDraw(env: AppEnv, d: ParsedDraw, results: { ticket: number; net: number }[], shadow: string | null) {
  const when = `${d.date.split('-').reverse().join('/')}${d.time ? ` ${d.time}` : ''}`;
  const t = results.length ? `נבדקו ${results.length} טפסים. ${results.filter((r) => r.net > 0).length ? 'יש זכייה!' : 'בלי זכייה.'}` : 'אין טפסים פעילים להגרלה הזאת.';
  await push(env, 'draw', { title: `צ'אנס ${d.no} – ${drawText(d.cards)}`, message: `${when}\n${t}${shadow ? `\n${shadow}` : ''}`, priority: 2 });
}

interface TicketRow { id: number; created_at: string; month: string; game: GameId; picks: string; stake: number; draws: number; first_no: number; cost: number; ev: number; source: string; note: string | null }

async function checkTickets(env: AppEnv, d: ParsedDraw): Promise<{ ticket: number; net: number }[]> {
  const { results: tickets } = await env.DB.prepare("SELECT * FROM tickets WHERE lottery = 'chance' AND first_no <= ?1 AND first_no + draws > ?1 AND id NOT IN (SELECT ticket_id FROM ticket_results WHERE draw_no = ?1)").bind(d.no).all<TicketRow>();
  const out: { ticket: number; net: number }[] = [];
  for (const t of tickets) {
    const picks = JSON.parse(t.picks) as Picks;
    const pr = ticketPrize({ game: t.game, picks, stake: t.stake }, d.cards);
    await env.DB.prepare('INSERT OR IGNORE INTO ticket_results (ticket_id, draw_no, draw_date, month, hits, gross, net, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(t.id, d.no, d.date, d.date.slice(0, 7), pr.bestHits, pr.gross, pr.net, new Date().toISOString()).run();
    out.push({ ticket: t.id, net: pr.net });
    if (pr.net > 0) {
      await push(env, 'win', {
        title: '🎉 קלף חם – זכית!',
        message: `הגרלה ${d.no}: ${drawText(d.cards)}\nטופס #${t.id} (${RULES.games[t.game].he}, ${t.stake} ₪): ${picksText(picks)}\nזכייה: ${fmtMoney(pr.net)}${pr.gross !== pr.net ? ` (ברוטו ${fmtMoney(pr.gross)})` : ''}`,
        priority: 4, tags: ['tada'],
      });
    }
  }
  return out;
}

function picksText(p: Picks): string {
  return p.map((a, s) => (a.length ? `${RULES.deck.suits[s].symbol}${a.map((c) => RULES.deck.cards[c]).join('/')}` : '')).filter(Boolean).join(' ');
}

// ---------------- personal data ----------------
/** lottoAlert: first-prize amount for the jackpot push; null = automatic (EV in the top quarter of the last year). */
interface Settings { budget: number; profile: Profile; lottoAlert?: number | null }
const getSettings = (env: AppEnv) => getMeta<Settings>(env, 'settings', { budget: DEFAULT_BUDGET, profile: 'small' });

async function monthMoney(env: AppEnv, month: string): Promise<MonthMoney> {
  const s = await env.DB.prepare('SELECT COALESCE(SUM(cost),0) AS spent, COALESCE(SUM(cost*ev),0) AS expected FROM tickets WHERE month = ?').bind(month).first<{ spent: number; expected: number }>();
  const w = await env.DB.prepare('SELECT COALESCE(SUM(net),0) AS won FROM ticket_results WHERE month = ?').bind(month).first<{ won: number }>();
  return { month, spent: s?.spent ?? 0, won: w?.won ?? 0, expected: s?.expected ?? 0 };
}

async function allMonths(env: AppEnv): Promise<MonthMoney[]> {
  const { results: a } = await env.DB.prepare('SELECT month, SUM(cost) AS spent, SUM(cost*ev) AS expected FROM tickets GROUP BY month').all<{ month: string; spent: number; expected: number }>();
  const { results: b } = await env.DB.prepare('SELECT month, SUM(net) AS won FROM ticket_results GROUP BY month').all<{ month: string; won: number }>();
  const map = new Map<string, MonthMoney>();
  for (const r of a) map.set(r.month, { month: r.month, spent: r.spent, won: 0, expected: r.expected });
  for (const r of b) { const m = map.get(r.month) ?? { month: r.month, spent: 0, won: 0, expected: 0 }; m.won = r.won; map.set(r.month, m); }
  return [...map.values()].sort((x, y) => y.month.localeCompare(x.month));
}

/** This month per game, for the money screen (the budget itself is shared). */
async function moneyByGame(env: AppEnv, month: string) {
  const { results: a } = await env.DB.prepare('SELECT lottery, COALESCE(SUM(cost),0) AS spent, COUNT(*) AS n FROM tickets WHERE month = ? GROUP BY lottery').bind(month).all<{ lottery: string; spent: number; n: number }>();
  const { results: b } = await env.DB.prepare('SELECT t.lottery AS lottery, COALESCE(SUM(r.net),0) AS won FROM ticket_results r JOIN tickets t ON t.id = r.ticket_id WHERE r.month = ? GROUP BY t.lottery').bind(month).all<{ lottery: string; won: number }>();
  return ['chance', 'lotto'].map((g) => ({ lottery: g, spent: a.find((x) => x.lottery === g)?.spent ?? 0, tickets: a.find((x) => x.lottery === g)?.n ?? 0, won: b.find((x) => x.lottery === g)?.won ?? 0 }));
}

async function activePromoFactor(env: AppEnv): Promise<number> {
  const r = await env.DB.prepare('SELECT MAX(factor) AS f FROM promos WHERE active = 1').first<{ f: number | null }>();
  return r?.f && r.f > 1 ? r.f : 1;
}

/** Today's recommendation, stored so the push, the app and the "bought" button all agree. */
async function todaysRec(env: AppEnv, opts: { create: boolean }): Promise<{ rec: (Recommendation & { date: string }) | null; reason?: string }> {
  const now = ilParts();
  const key = `rec:${now.date}`;
  const stored = await getMeta<(Recommendation & { date: string }) | null>(env, key, null);
  const settings = await getSettings(env);
  const money = await monthMoney(env, now.month);
  const b = budgetState(money, settings.budget);
  if (b.exhausted) return { rec: null, reason: 'התקציב החודשי נגמר. ההמלצה תחזור בחודש הבא.' };
  if (stored && stored.cost <= b.remaining) return { rec: stored };
  if (!opts.create) return { rec: null };
  const bias = await getMeta<BiasDecision | null>(env, 'bias', null);
  const rec = recommend({ profile: settings.profile, month: money, budget: settings.budget, todayDay: now.d, biasCards: bias?.active ? bias.biasedCards : null, promoFactor: await activePromoFactor(env) });
  if (!rec) return { rec: null, reason: 'אין טופס שנכנס בתקציב של היום.' };
  // same game and stake as the shadow of that draw → the same cards, so buying it marks the shadow "שיחקתי בו"
  const last = await lastKnown(env);
  const sh = await shadowPicksFor(env, 'chance', nextDraw({ no: last.no, date: last.date, time: last.time }).no, { game: rec.game, picks: rec.picks, stake: rec.stake, draws: 1 });
  if (sh && !rec.biased) rec.picks = (sh as TicketSpec).picks;
  const full = { ...rec, date: now.date };
  await setMeta(env, key, full);
  return { rec: full };
}

async function createTicket(env: AppEnv, spec: TicketSpec, source: string, note: string | null) {
  const problem = validateTicket(spec);
  if (problem) throw new Error(problem);
  const last = await lastKnown(env);
  const nd = nextDraw({ no: last.no, date: last.date, time: last.time });
  const now = ilParts();
  const cost = ticketCost(spec);
  const ev = evForTicket(spec, RULES, await activePromoFactor(env)).ev;
  const r = await env.DB.prepare('INSERT INTO tickets (created_at, month, game, picks, stake, draws, first_no, cost, ev, source, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id')
    .bind(new Date().toISOString(), now.month, spec.game, JSON.stringify(spec.picks), spec.stake, spec.draws, nd.no, cost, ev, source, note).first<{ id: number }>();
  return { id: r!.id, first_no: nd.no, first_at: nd.at, cost, ev };
}

// ---------------- shadow tickets ----------------
/** Every upcoming Chance draw whose sale closes within 36 hours gets its shadow now (only the missing ones are written).
 *  The engine's ticket for a fresh month at the default budget: it does not depend on the real budget, and the
 *  static archive (public) shows nothing personal. Then the next Lotto draw. */
async function ensureShadows(env: AppEnv, now = Date.now()) {
  const last = await lastKnown(env);
  const nd = nextDraw({ no: last.no, date: last.date, time: last.time }, now);
  const slots = slotsAfter(now, 24).map((sl, i) => ({ ...sl, no: nd.no + i })).filter((sl) => sl.at > now + LOCK_MARGIN_MS && sl.at <= now + 36 * 3600e3);
  const have = await existingIds(env, slots.map((sl) => shadowId('chance', sl.no)));
  const missing = slots.filter((sl) => !have.has(shadowId('chance', sl.no)));
  const settings = await getSettings(env);
  const made: number[] = [];
  if (missing.length) {
    const bias = await getMeta<BiasDecision | null>(env, 'bias', null);
    const promo = await activePromoFactor(env);
    for (const sl of missing) {
      const fresh: MonthMoney = { month: sl.date.slice(0, 7), spent: 0, won: 0, expected: 0 };
      const rec = recommend({ profile: settings.profile, month: fresh, budget: DEFAULT_BUDGET, todayDay: 1, biasCards: bias?.active ? bias.biasedCards : null, promoFactor: promo });
      if (!rec) continue;
      const spec: TicketSpec = { game: rec.game, picks: rec.picks, stake: rec.stake, draws: 1 };
      if (await insertShadow(env, { lottery: 'chance', drawNo: sl.no, drawDate: sl.date, drawTime: sl.hm, closesAt: sl.at, spec, cost: rec.cost, ev: rec.evPerShekel }, now)) made.push(sl.no);
    }
  }
  const l = await ensureLottoShadow(env, settings.profile, now);
  return { chance: made, lotto: l.lotto };
}

// ---------------- jobs ----------------
/** Morning push. On a Lotto day the Lotto form rides in the same push; both come from the one shared budget. */
async function jobMorning(env: AppEnv, force = false) {
  const now = ilParts();
  if (!force && now.wd === 6) return { skipped: 'shabbat' };
  if (!force && (await getMeta<string | null>(env, 'morning_sent', null)) === now.date) return { skipped: 'already sent' };
  const { rec, reason } = await todaysRec(env, { create: true });
  const settings = await getSettings(env);
  const b = budgetState(await monthMoney(env, now.month), settings.budget);
  const { rec: lrec } = await lottoRec(env, { remaining: b.remaining - (rec?.cost ?? 0), profile: settings.profile, create: true });
  if (!rec && !lrec) return { skipped: reason };
  const last = await lastKnown(env);
  const nd = nextDraw({ no: last.no, date: last.date, time: last.time });
  const chanceSpec: TicketSpec | undefined = rec ? { game: rec.game, picks: rec.picks, stake: rec.stake, draws: rec.draws } : undefined;
  const lines: string[] = [];
  if (rec) lines.push(
    `🃏 ${rec.gameHe} · ${rec.stake} ₪ · הגרלה ${nd.no} – ${heSlot(nd)}`,
    `  קלפים: ${picksText(rec.picks)}`,
    `  החזר צפוי: ${(rec.evPerShekel * 100).toFixed(1)}%${rec.biased ? ' · מצב הטיה פעיל' : ' · הקלפים באקראי, אין קלף "חם"'}`,
  );
  if (lrec) lines.push(...lottoRecLines(lrec));
  // one single-use token per button; each carries exactly what it records
  const tokens: { label: string; payload: { chance?: TicketSpec; lotto?: LottoTicket } }[] = [];
  if (rec && lrec) tokens.push({ label: 'קניתי ✓', payload: { chance: chanceSpec, lotto: lrec.ticket } }, { label: "רק צ'אנס", payload: { chance: chanceSpec } }, { label: 'רק לוטו', payload: { lotto: lrec.ticket } });
  else if (rec) tokens.push({ label: 'קניתי ✓', payload: { chance: chanceSpec } });
  else if (lrec) tokens.push({ label: 'קניתי ✓', payload: { lotto: lrec.ticket } });
  const actions = [];
  const made: string[] = [];
  for (const t of tokens) {
    const token = randomToken();
    await env.DB.prepare('INSERT INTO buy_tokens (token, payload, expires_at) VALUES (?, ?, ?)').bind(token, JSON.stringify(t.payload), Date.now() + TOKEN_TTL_MS).run();
    actions.push({ action: 'http', label: t.label, url: `${env.PUBLIC_URL}/api/buy/${token}`, method: 'POST', clear: true });
    made.push(token);
  }
  const ok = await push(env, 'morning', {
    title: lrec ? '🔥 קלף חם – טופס לוטו להיום' : '🔥 קלף חם – הטופס של היום',
    message: lines.join('\n'),
    priority: 3,
    actions,
  });
  if (ok && !force) await setMeta(env, 'morning_sent', now.date); // a forced (test) push does not replace the real one
  return { sent: ok, chance: !!rec, lotto: !!lrec, tokens: force ? made : undefined };
}

async function jobSummary(env: AppEnv, force = false) {
  const now = ilParts();
  const today = now.date;
  const startUtc = new Date(Date.now() - 36 * 3600e3).toISOString();
  // results checked today (Lotto results of last night arrive this morning) and tickets saved today, per game
  const { results: checked } = await env.DB.prepare('SELECT r.net, r.checked_at, t.lottery FROM ticket_results r JOIN tickets t ON t.id = r.ticket_id WHERE r.checked_at >= ?').bind(startUtc).all<{ net: number; checked_at: string; lottery: string }>();
  const { results: bought } = await env.DB.prepare('SELECT cost, created_at, lottery FROM tickets WHERE created_at >= ?').bind(startUtc).all<{ cost: number; created_at: string; lottery: string }>();
  const isToday = (iso: string) => ilParts(Date.parse(iso)).date === today;
  const per = (g: string) => {
    const rs = checked.filter((r) => r.lottery === g && isToday(r.checked_at));
    return { n: rs.length, wins: rs.filter((r) => r.net > 0).length, won: rs.reduce((a, r) => a + r.net, 0), spent: bought.filter((t) => t.lottery === g && isToday(t.created_at)).reduce((a, t) => a + t.cost, 0) };
  };
  const ch = per('chance'), lo = per('lotto');
  const res = { n: ch.n + lo.n, wins: ch.wins + lo.wins, won: ch.won + lo.won };
  const spentToday = ch.spent + lo.spent;
  const shadow = await shadowSummary(env);
  if (!force && !res.n && !spentToday && !shadow.today.checked) return { skipped: 'no active tickets today' };
  const settings = await getSettings(env);
  const b = budgetState(await monthMoney(env, now.month), settings.budget);
  const net = res.won - spentToday;
  const ok = await push(env, 'summary', {
    title: 'קלף חם – סיכום היום',
    message: [
      `נבדקו ${res.n} טפסים, ${res.wins} זכו.`,
      ...[["צ'אנס", ch], ['לוטו', lo]].filter(([, g]) => (g as typeof ch).n || (g as typeof ch).spent).map(([he, g]) => { const x = g as typeof ch; return `${he}: ${x.n} נבדקו, ${x.wins} זכו · הוצאה ${fmtMoney(x.spent)} · זכיות ${fmtMoney(x.won)}`; }),
      `נטו היום: ${net >= 0 ? '+' : '−'}${fmtMoney(Math.abs(net))} (הוצאה ${fmtMoney(spentToday)}, זכיות ${fmtMoney(res.won)})`,
      `תקציב החודש: נשארו ${fmtMoney(b.remaining)} מתוך ${fmtMoney(settings.budget)}${b.locked ? ` · נעול ${fmtMoney(b.locked)}` : ''}`,
      shadow.line,
    ].join('\n'),
    priority: 3,
  });
  return { sent: ok };
}

async function loadFullArchive(env: AppEnv) {
  const m = await getManifest(env);
  const files = await Promise.all(m.years.map(async (y) => {
    const r = await fetch(`${env.ARCHIVE_URL}${y.file}`, { cf: { cacheTtl: 3600, cacheEverything: true } } as RequestInit);
    if (!r.ok) throw new Error(`${y.file} → HTTP ${r.status}`);
    return (await r.json()) as YearFile;
  }));
  return decodeArchive(files, await recentDraws(env));
}

async function computeBias(env: AppEnv): Promise<BiasDecision> {
  const a = await loadFullArchive(env);
  const sp = splitForBias(a.n);
  const d = decideBias(aggregate(a.cards, ...sp.discovery), aggregate(a.cards, ...sp.validation));
  const full = runTests(aggregate(a.cards));
  const decision = { ...d, checkedAt: new Date().toISOString(), full, n: a.n };
  if (env.DB.nonEssentialAllowed) await setMeta(env, 'bias', decision);
  return decision;
}

/** Deletes D1 draws that the live static archive already contains (after the monthly roll was deployed). */
async function pruneRolled(env: AppEnv) {
  const m = await getManifest(env);
  const r = await env.DB.prepare('DELETE FROM draws WHERE no <= ?').bind(m.lastNo).run();
  return { archiveLastNo: m.lastNo, deleted: r.meta.changes ?? 0 };
}

async function jobPromos(env: AppEnv) {
  const pages = [PAIS_RESULTS, PAIS_HOME, RULES.source.howToPlay];
  const found: { id: string; text: string; factor: number; url: string }[] = [];
  let reached = 0;
  for (const url of pages) {
    try { for (const p of await findPromos(await fetchText(url))) found.push({ ...p, url }); reached++; } catch { /* counted below */ }
  }
  if (!reached) throw new Error('promo scan: no page reachable');
  if (!env.DB.nonEssentialAllowed) return { found: found.length, skipped: 'D1 write limit' };
  const nowIso = new Date().toISOString();
  const { results: known } = await env.DB.prepare('SELECT id FROM promos').all<{ id: string }>();
  const knownIds = new Set(known.map((k) => k.id));
  const fresh = found.filter((p) => !knownIds.has(p.id));
  for (const p of found) {
    await env.DB.prepare('INSERT INTO promos (id, text, factor, url, first_seen, last_seen, active) VALUES (?, ?, ?, ?, ?, ?, 1) ON CONFLICT(id) DO UPDATE SET last_seen = excluded.last_seen, active = 1').bind(p.id, p.text, p.factor, p.url, nowIso, nowIso).run();
  }
  const ids = found.map((p) => p.id);
  await env.DB.prepare(`UPDATE promos SET active = 0 WHERE active = 1 ${ids.length ? `AND id NOT IN (${ids.map(() => '?').join(',')})` : ''}`).bind(...ids).run();
  for (const p of fresh) {
    const settings = await getSettings(env);
    const best = bestForProfile(settings.profile, Infinity, RULES, p.factor);
    const pct = best ? (best.evPerShekel * 100).toFixed(1) : '?';
    await push(env, 'promo', { title: `מבצע בצ'אנס – ההחזר עלה ל-${pct}%`, message: `${p.text}\n\nהטופס המשתלם עכשיו: ${best?.gameHe ?? '?'} (${pct}% החזר צפוי${p.factor > 1 ? `, פרסים ×${p.factor}` : ''}).\nכדאי לוודא את תנאי המבצע באתר.`, priority: 4, click: p.url });
  }
  return { found: found.length, fresh: fresh.length };
}

async function jobRules(env: AppEnv, force = false) {
  const html = await fetchText(RULES.source.howToPlay);
  const fp = await rulesFingerprint(html);
  const table = pagePrizeTable(html);
  const prizeDiff = Object.entries(RULES.games).filter(([g, v]) => JSON.stringify(table[g]) !== JSON.stringify(v.prizes)).map(([g]) => g);
  const changed = fp !== RULES.fingerprint || prizeDiff.length > 0;
  const state = await getMeta<{ fp: string; notifiedFp?: string; changed: boolean; prizeDiff: string[]; checkedAt: string } | null>(env, 'rules_check', null);
  const next = { fp, changed, prizeDiff, checkedAt: new Date().toISOString(), notifiedFp: state?.notifiedFp };
  if (changed && (state?.notifiedFp !== fp || force)) {
    const ok = await push(env, 'rules', { title: "חוקי הצ'אנס השתנו", message: `עמוד החוקים באתר מפעל הפיס השתנה מאז הבדיקה האחרונה (${RULES.source.checkedAt}).${prizeDiff.length ? `\nטבלת הפרסים שונה ב: ${prizeDiff.map((g) => RULES.games[g as GameId].he).join(', ')}` : ''}\nעד לעדכון rules.json החישובים נשארים לפי החוקים הקודמים.`, priority: 4, click: RULES.source.howToPlay });
    if (ok) next.notifiedFp = fp;
  }
  await setMeta(env, 'rules_check', next);
  return next;
}

/** Runs a job and keeps the failure streak; one push after 3 failures in a row.
 *  Health is written only when something changed or every 6 hours (each write is a D1 row written). */
async function tracked(env: AppEnv, name: string, fn: () => Promise<unknown>) {
  const key = `health:${name}`;
  const h = await getMeta<{ streak: number; lastOk?: string; lastError?: string; alerted?: boolean }>(env, key, { streak: 0 });
  try {
    const r = await fn();
    const stale = !h.lastOk || Date.now() - Date.parse(h.lastOk) > 6 * 3600e3;
    if ((h.streak > 0 || stale) && env.DB.nonEssentialAllowed) await setMeta(env, key, { streak: 0, lastOk: new Date().toISOString(), lastResult: r });
    return r;
  } catch (e) {
    const streak = h.streak + 1;
    let alerted = h.alerted ?? false;
    if (streak >= 3 && !alerted) {
      alerted = await push(env, 'error', { title: 'קלף חם – תקלה', message: `"${name}" נכשל ${streak} פעמים ברצף.\n${String(e).slice(0, 300)}`, priority: 3 });
    }
    try { await setMeta(env, key, { ...h, streak, lastError: String(e).slice(0, 500), lastErrorAt: new Date().toISOString(), alerted }); } catch { /* D1 may be the failure */ }
    return { error: String(e) };
  }
}

/** First run after the schema exists: fill every draw since the static archive ends, then one push. */
async function finishMigration(env: AppEnv) {
  const m = await getMeta<{ state: string } | null>(env, 'migration', null);
  const lm = await getMeta<{ state: string } | null>(env, 'lotto_migration', null);
  const chancePending = m?.state === 'pending', lottoPending = lm?.state === 'pending';
  if (!chancePending && !lottoPending) return;
  let lottoN = 0;
  if (lottoPending) {
    const lr = (await tracked(env, 'lotto', () => jobLotto(env, { quiet: true }))) as { added?: number[]; error?: string };
    if (!lr || lr.error || !lr.added) return; // retried on the next run
    lottoN = lr.added.length;
    await setMeta(env, 'lotto_migration', { state: 'done', at: new Date().toISOString(), added: lottoN });
  }
  if (!chancePending) return;
  const r = (await tracked(env, 'draws', () => jobDraws(env, { quiet: true, strict: true }))) as { added?: number[]; error?: string };
  if (!r || r.error || !r.added) return; // retried on the next run
  const n = r.added.length;
  await push(env, 'migration', { title: 'קלף חם', message: `קלף חם – המעבר הושלם, ${n} הגרלות הושלמו${lottoN ? `\nלוטו: ${lottoN} הגרלות` : ''}`, priority: 3, tags: ['white_check_mark'] });
  await setMeta(env, 'migration', { state: 'done', at: new Date().toISOString(), added: n, last: r.added.at(-1) ?? null });
}

async function scheduled(cron: string, env: AppEnv) {
  const now = ilParts();
  const schema = await ensureSchema(env.DB, true);
  if (schema.state === 'failed' || schema.state === 'missing') {
    // most likely the daily write quota: quiet during the switch, then at most one push a day; retried every run
    if (Date.now() >= QUIET_UNTIL && cron === '10 * * * *' && now.hh === 9) {
      await push(env, 'error', { title: 'קלף חם – תקלה', message: `יצירת מבנה מסד הנתונים נכשלת.\n${'error' in schema ? schema.error.slice(0, 300) : ''}`, priority: 3 });
    }
    return;
  }
  if (schema.state === 'created') { try { await env.DB.load(); } catch { /* counter starts next run */ } }
  await finishMigration(env);
  // every run, every hour: the shadows of the coming draws exist before their sales close (writes only the missing)
  await tracked(env, 'shadow', () => ensureShadows(env));
  if (cron === '10 * * * *') {
    if (now.hh < 9 || now.hh > 23) return;
    await tracked(env, 'draws', () => jobDraws(env));
    const settings = await getSettings(env);
    await tracked(env, 'lotto', () => jobLotto(env, { alertJackpot: settings.lottoAlert ?? null }));
    if (now.hh === 9) {
      await tracked(env, 'promos', () => jobPromos(env));
      await tracked(env, 'fairness', () => computeBias(env));
      await tracked(env, 'prune', async () => ({ chance: await pruneRolled(env), lotto: await pruneLotto(env), shadow: await pruneShadows(env) }));
      if (env.DB.nonEssentialAllowed) {
        await env.DB.prepare('DELETE FROM buy_tokens WHERE expires_at < ?').bind(Date.now() - 7 * 864e5).run();
        await env.DB.prepare("DELETE FROM push_log WHERE at < datetime('now', '-60 days')").run();
      }
    }
    if (now.wd === 0 && now.hh === 10) {
      await tracked(env, 'rules', () => jobRules(env));
      await tracked(env, 'lotto-rules', () => jobLottoRules(env));
    }
  } else if (cron === '30 * * * *') {
    if (now.hh === 9) await tracked(env, 'morning', () => jobMorning(env));
    if (now.hh === 21 && now.wd !== 6) await tracked(env, 'summary', () => jobSummary(env));
  }
}

// ---------------- HTTP ----------------
async function publicSummary(env: AppEnv) {
  const m = await getManifest(env);
  const d1 = (await recentDraws(env, 12)).filter((d) => d.no > m.lastNo);
  const recent = [...d1, ...m.tail].slice(0, 12);
  const extra = await env.DB.prepare('SELECT COUNT(*) AS n FROM draws WHERE no > ?').bind(m.lastNo).first<{ n: number }>();
  const total = { n: m.total + (extra?.n ?? 0), first: m.firstDate };
  const last = recent[0];
  const next = last ? nextDraw({ no: last.no, date: last.date, time: last.time }) : null;
  const { results: promos } = await env.DB.prepare('SELECT id, text, factor, url, first_seen, last_seen FROM promos WHERE active = 1').all();
  const bias = await getMeta<(BiasDecision & { full?: unknown; n?: number }) | null>(env, 'bias', null);
  const rules = await getMeta(env, 'rules_check', null);
  const health = await getMeta(env, 'health:draws', null);
  const factor = await activePromoFactor(env);
  return {
    draws: recent,
    total: total?.n ?? 0, firstDate: total?.first ?? null,
    next,
    promos, promoFactor: factor,
    bias: bias ? { active: bias.active, biasedCards: bias.biasedCards, checkedAt: bias.checkedAt, discoveryN: bias.discoveryN, validationN: bias.validationN } : null,
    rules, health,
    bestByProfile: Object.fromEntries((Object.keys(PROFILES) as Profile[]).map((p) => [p, bestForProfile(p, Infinity, RULES, factor)])),
  };
}

let schemaReady = false; // per isolate: once seen, never checked again

async function handle(req: Request, env: AppEnv, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

  if (path === '/' ) return Response.redirect(env.WEB_URL, 302);
  if (!schemaReady) {
    const st = await ensureSchema(env.DB, false);
    if (st.state !== 'ready') return err('מסד הנתונים בהקמה – הוא ייווצר בריצה הקרובה של השרת. נסו שוב בעוד שעה.', 503);
    schemaReady = true;
  }
  if (path === '/api/public' && req.method === 'GET') return json(await publicSummary(env), 200, { 'cache-control': 'public, max-age=30' });
  if (path === '/api/rules' && req.method === 'GET') return json({ rules: RULES, ev: evTable(RULES, await activePromoFactor(env)) });
  // draws newer than the static archive (D1). The apps merge them with archive/*.json from GitHub Pages.
  if (path === '/api/recent' && req.method === 'GET') return json({ draws: await recentDraws(env) }, 200, { 'cache-control': 'public, max-age=60' });
  if (path === '/api/usage' && req.method === 'GET') return json({ date: env.DB.utcDate(), rowsWrittenToday: env.DB.total, softLimit: 50000, dailyLimit: 100000, migration: await getMeta(env, 'migration', null) });
  if (path === '/api/lotto/public' && req.method === 'GET') return json(await lottoPublic(env), 200, { 'cache-control': 'public, max-age=30' });
  // Lotto draws newer than the static archive (D1). The apps merge them with archive/lotto/*.json.
  if (path === '/api/lotto/recent' && req.method === 'GET') return json({ draws: await recentLotto(env) }, 200, { 'cache-control': 'public, max-age=60' });
  // shadow tickets newer than the static archive (archive/shadow/). Public: the engine's tickets, nothing personal.
  if (path === '/api/shadow/recent' && req.method === 'GET') {
    const m = await getShadowManifest(env);
    return json({ shadows: await recentShadows(env), archive: { until: m.until, rolledAt: m.rolledAt } }, 200, { 'cache-control': 'public, max-age=60' });
  }
  if (path === '/api/fairness' && req.method === 'GET') return json(await getMeta(env, 'bias', null));
  if (path === '/api/health') {
    const keys = ['draws', 'lotto', 'promos', 'fairness', 'prune', 'rules', 'lotto-rules', 'morning', 'summary', 'shadow'];
    const out: Record<string, unknown> = {};
    for (const k of keys) out[k] = await getMeta(env, `health:${k}`, null);
    return json(out);
  }

  // "קניתי ✓" – single-use token from the morning push; it does not carry the personal code
  const buy = path.match(/^\/api\/buy\/([0-9a-f]{48})$/);
  if (buy) {
    const token = buy[1];
    const row = await env.DB.prepare('SELECT * FROM buy_tokens WHERE token = ?').bind(token).first<{ token: string; payload: string; expires_at: number; used_at: number | null; ticket_id: number | null }>();
    const page = (title: string, body: string, status = 200) => new Response(`<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font-family:system-ui;background:#120b0a;color:#fbe9e0;display:grid;place-items:center;min-height:90vh;text-align:center"><div><h1>${title}</h1><p>${body}</p><p><a style="color:#ff8a4c" href="${env.WEB_URL}">לאפליקציה</a></p></div>`, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...CORS } });
    if (!row) return req.method === 'GET' ? page('הקישור לא תקף', 'לא נמצא טופס עבור הקישור הזה.', 404) : err('טוקן לא תקף', 404);
    if (row.used_at) return req.method === 'GET' ? page('כבר נרשם', `הטופס נרשם כבר (#${row.ticket_id}).`) : json({ ok: true, already: true, ticket: row.ticket_id });
    if (row.expires_at < Date.now()) return req.method === 'GET' ? page('פג תוקף', 'הקישור תקף 24 שעות בלבד.', 410) : err('פג תוקף הטוקן', 410);
    if (req.method === 'GET') return page('לרשום את הטופס?', `<form method="post"><button style="font:inherit;font-size:1.3rem;padding:.8em 2em;border-radius:16px;border:0;background:#ff5a1f;color:#fff">קניתי ✓</button></form>`);
    if (req.method !== 'POST') return err('method', 405);
    // claim the token first, so two taps cannot record two tickets
    const claim = await env.DB.prepare('UPDATE buy_tokens SET used_at = ? WHERE token = ? AND used_at IS NULL').bind(Date.now(), token).run();
    if (!claim.meta.changes) return json({ ok: true, already: true });
    try {
      const raw = JSON.parse(row.payload) as TicketSpec | { chance?: TicketSpec; lotto?: LottoTicket };
      const p = 'game' in raw ? { chance: raw as TicketSpec } : raw;
      const made: { id: number; first_no: number; lottery: string }[] = [];
      if (p.chance) { const t = await createTicket(env, p.chance, 'push', null); made.push({ id: t.id, first_no: t.first_no, lottery: 'chance' }); }
      if (p.lotto) { const t = await createLottoTicket(env, p.lotto, 'push', null); made.push({ id: t.id, first_no: t.first_no, lottery: 'lotto' }); }
      await env.DB.prepare('UPDATE buy_tokens SET ticket_id = ? WHERE token = ?').bind(made[0]?.id ?? null, token).run();
      const text = made.map((t) => `טופס ${t.lottery === 'lotto' ? 'לוטו' : "צ'אנס"} #${t.id} נרשם להגרלה ${t.first_no}.`).join('<br>');
      if ((req.headers.get('content-type') ?? '').includes('form')) return page('נרשם ✓', text);
      return json({ ok: true, ticket: made[0], tickets: made });
    } catch (e) {
      await env.DB.prepare('UPDATE buy_tokens SET used_at = NULL WHERE token = ?').bind(token).run();
      return err(String(e), 500);
    }
  }

  if (!path.startsWith('/api/')) return err('not found', 404);
  const denied = await authorized(req, env);
  if (denied) return denied;

  if (path === '/api/auth' && req.method === 'POST') return json({ ok: true });
  if (path === '/api/me' && req.method === 'GET') {
    const now = ilParts();
    const settings = await getSettings(env);
    const months = await allMonths(env);
    const cur = months.find((m) => m.month === now.month) ?? { month: now.month, spent: 0, won: 0, expected: 0 };
    const { rec, reason } = await todaysRec(env, { create: true });
    const budget = budgetState(cur, settings.budget);
    const lotto = await lottoRec(env, { remaining: budget.remaining - (rec?.cost ?? 0), profile: settings.profile, create: true });
    const { results: tickets } = await env.DB.prepare('SELECT * FROM tickets ORDER BY id DESC LIMIT 300').all<TicketRow & { lottery: string }>();
    const ids = tickets.map((t) => t.id);
    const results = ids.length ? (await env.DB.prepare(`SELECT * FROM ticket_results WHERE ticket_id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all()).results : [];
    const last = await lastKnown(env);
    return json({
      settings, months, budget, rec, recReason: reason, lottoRec: lotto.rec, lottoRecReason: lotto.reason, byGame: await moneyByGame(env, now.month),
      tickets: tickets.map((t) => ({ ...t, picks: JSON.parse(t.picks) })), results, lastNo: last?.no ?? 0,
    });
  }
  if (path === '/api/settings' && req.method === 'POST') {
    const b = (await req.json()) as Partial<Settings>;
    const cur = await getSettings(env);
    const budget = b.budget === undefined ? cur.budget : Math.round(Number(b.budget));
    const profile = b.profile ?? cur.profile;
    const lottoAlert = b.lottoAlert === undefined ? cur.lottoAlert ?? null : b.lottoAlert === null ? null : Math.round(Number(b.lottoAlert));
    if (!(budget >= 0 && budget <= 100000)) return err('תקציב לא חוקי');
    if (!(profile in PROFILES)) return err('פרופיל לא חוקי');
    if (lottoAlert !== null && !(lottoAlert >= 1_000_000 && lottoAlert <= 100_000_000)) return err('סף התראת קופה לא חוקי');
    await setMeta(env, 'settings', { budget, profile, lottoAlert });
    if (profile !== cur.profile) await env.DB.prepare('DELETE FROM meta WHERE k IN (?, ?)').bind(`rec:${ilParts().date}`, `lrec:${ilParts().date}`).run();
    return json({ ok: true, settings: { budget, profile, lottoAlert } });
  }
  if (path === '/api/tickets' && req.method === 'POST') {
    const b = (await req.json()) as TicketSpec & { source?: string; note?: string; lottery?: string; ticket?: LottoTicket };
    const source = ['manual', 'generator'].includes(b.source ?? '') ? b.source! : 'manual';
    if (b.lottery === 'lotto') {
      try { return json({ ok: true, ticket: await createLottoTicket(env, b.ticket as LottoTicket, source, b.note?.slice(0, 200) ?? null) }); } catch (e) { return err(e instanceof Error ? e.message : String(e)); }
    }
    try {
      return json({ ok: true, ticket: await createTicket(env, { game: b.game, picks: b.picks, stake: Number(b.stake), draws: Number(b.draws ?? 1) }, source, b.note?.slice(0, 200) ?? null) });
    } catch (e) { return err(e instanceof Error ? e.message : String(e)); }
  }
  const del = path.match(/^\/api\/tickets\/(\d+)$/);
  if (del && req.method === 'DELETE') {
    await env.DB.batch([env.DB.prepare('DELETE FROM ticket_results WHERE ticket_id = ?').bind(Number(del[1])), env.DB.prepare('DELETE FROM tickets WHERE id = ?').bind(Number(del[1]))]);
    return json({ ok: true });
  }
  if (path === '/api/admin/run' && req.method === 'POST') {
    const job = url.searchParams.get('job');
    const force = url.searchParams.get('force') === '1';
    const jobs: Record<string, () => Promise<unknown>> = {
      draws: () => jobDraws(env), morning: () => jobMorning(env, force), summary: () => jobSummary(env, force),
      promos: () => jobPromos(env), fairness: () => computeBias(env).then((d) => ({ active: d.active, biasedCards: d.biasedCards, n: d.discoveryN + d.validationN })), rules: () => jobRules(env, force),
      prune: async () => ({ chance: await pruneRolled(env), lotto: await pruneLotto(env), shadow: await pruneShadows(env) }),
      lotto: async () => jobLotto(env, { alertJackpot: (await getSettings(env)).lottoAlert ?? null }), 'lotto-rules': () => jobLottoRules(env, force),
      shadow: () => ensureShadows(env),
    };
    if (!job || !jobs[job]) return err('unknown job');
    try { return json({ ok: true, result: await tracked(env, job, jobs[job]) }); } catch (e) { return err(String(e), 500); }
  }
  return err('not found', 404);
}

/** Wraps every invocation: counts rows written, warns once above the soft limit, saves the daily counter. */
async function withDb<T>(env: Env, fn: (e: AppEnv) => Promise<T>): Promise<T> {
  const db = new Db(env.DB);
  const appEnv: AppEnv = { ...env, DB: db };
  try { await db.load(); } catch { /* D1 unavailable: keep going, writes will fail on their own */ }
  try {
    return await fn(appEnv);
  } finally {
    try {
      if (db.shouldAlert()) await push(appEnv, 'quota', { title: 'קלף חם – מתקרבים למכסת D1', message: `נכתבו היום ${db.total.toLocaleString('he-IL')} שורות ב-D1 (המכסה החינמית: 100,000 ביום, מתאפסת ב-00:00 UTC).\nכתיבות לא חיוניות (לוגים, מבצעים, מטמון) עצרו עד האיפוס. הגרלות, טפסים וזכיות ממשיכים.`, priority: 4 });
      await db.flush();
    } catch { /* never fail the request because of the counter */ }
  }
}

export default {
  fetch(req: Request, env: Env, ctx: ExecutionContext) {
    return withDb(env, (e) => handle(req, e, ctx)).catch((er) => err(`server error: ${er instanceof Error ? er.message : er}`, 500));
  },
  scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(withDb(env, (e) => scheduled(controller.cron, e)));
  },
};
