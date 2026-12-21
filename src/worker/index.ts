// קלף חם – Worker: public draw data, personal data behind the code, cron jobs and ntfy pushes.
import { RULES, drawText, type GameId } from '../shared/rules';
import { evForTicket, evTable, ticketCost, ticketPrize, validateTicket, bestForProfile, PROFILES, type Picks, type Profile, type TicketSpec } from '../shared/ev';
import { parseCsv, parsePaisPage, parsePaisResults, rulesFingerprint, pagePrizeTable, findPromos, type ParsedDraw } from '../shared/parse';
import { decodeArchive, type Manifest, type YearFile } from '../shared/archive';
import { Db } from './db';
import { ensureSchema, QUIET_UNTIL } from './bootstrap';
import { aggregate, decideBias, splitForBias, runTests, type BiasDecision } from '../shared/stats';
import { budgetState, type MonthMoney } from '../shared/money';
import { recommend, type Recommendation } from '../shared/strategy';
import { ilParts, nextDraw, heSlot } from '../shared/time';

export interface Env {
  DB: D1Database;
  PERSONAL_CODE: string;
  NTFY_TOPIC: string;
  PUBLIC_URL: string; // this Worker
  WEB_URL: string;    // Pages site
  ARCHIVE_URL: string; // static archive on GitHub Pages (…/archive/)
}
/** Env as the code sees it: DB is the counting wrapper. */
export type AppEnv = Omit<Env, 'DB'> & { DB: Db };

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const PAIS_RESULTS = 'https://www.pais.co.il/chance/';
const PAIS_HOME = 'https://www.pais.co.il/';
const PAIS_BACKUP = 'https://www.paisresults.co.il/index.php?t=chance';
const DEFAULT_BUDGET = 200;
const TOKEN_TTL_MS = 24 * 3600e3;

// ---------------- helpers ----------------
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type, x-kh-code', 'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS', 'access-control-max-age': '86400' };
const json = (data: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS, ...extra } });
const err = (message: string, status = 400) => json({ error: message }, status);

async function fetchText(url: string, timeoutMs = 20000): Promise<string> {
  const r = await fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'he-IL,he;q=0.9' }, signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw new Error(`${url} → HTTP ${r.status}`);
  const t = await r.text();
  if (!t) throw new Error(`${url} → empty body`);
  return t;
}

async function getMeta<T>(env: AppEnv, k: string, fallback: T): Promise<T> {
  const row = await env.DB.prepare('SELECT v FROM meta WHERE k = ?').bind(k).first<{ v: string }>();
  return row ? (JSON.parse(row.v) as T) : fallback;
}
async function setMeta(env: AppEnv, k: string, v: unknown) {
  await env.DB.prepare("INSERT INTO meta (k, v, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at").bind(k, JSON.stringify(v)).run();
}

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

function randomToken(bytes = 24): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ---------------- push ----------------
interface PushOpts { title: string; message: string; priority?: 1 | 2 | 3 | 4 | 5; tags?: string[]; actions?: unknown[]; click?: string }
async function push(env: AppEnv, kind: string, o: PushOpts): Promise<boolean> {
  let ok = false;
  try {
    const r = await fetch('https://ntfy.sh/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ topic: env.NTFY_TOPIC, title: o.title, message: o.message, priority: o.priority ?? 3, tags: o.tags, actions: o.actions, click: o.click ?? env.WEB_URL }),
    });
    ok = r.ok;
  } catch { ok = false; }
  try {
    if (env.DB.nonEssentialAllowed) await env.DB.prepare('INSERT INTO push_log (kind, title, ok) VALUES (?, ?, ?)').bind(kind, o.title, ok ? 1 : 0).run();
  } catch { /* the log is optional (e.g. no schema yet) */ }
  return ok;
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
    if (!opts.quiet && i >= fresh.length - 3) await pushDraw(env, d, results);
  }
  return { added, source };
}

async function pushDraw(env: AppEnv, d: ParsedDraw, results: { ticket: number; net: number }[]) {
  const when = `${d.date.split('-').reverse().join('/')}${d.time ? ` ${d.time}` : ''}`;
  const t = results.length ? `נבדקו ${results.length} טפסים. ${results.filter((r) => r.net > 0).length ? 'יש זכייה!' : 'בלי זכייה.'}` : 'אין טפסים פעילים להגרלה הזאת.';
  await push(env, 'draw', { title: `צ'אנס ${d.no} – ${drawText(d.cards)}`, message: `${when}\n${t}`, priority: 2 });
}

interface TicketRow { id: number; created_at: string; month: string; game: GameId; picks: string; stake: number; draws: number; first_no: number; cost: number; ev: number; source: string; note: string | null }

async function checkTickets(env: AppEnv, d: ParsedDraw): Promise<{ ticket: number; net: number }[]> {
  const { results: tickets } = await env.DB.prepare('SELECT * FROM tickets WHERE first_no <= ?1 AND first_no + draws > ?1 AND id NOT IN (SELECT ticket_id FROM ticket_results WHERE draw_no = ?1)').bind(d.no).all<TicketRow>();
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

const fmtMoney = (x: number) => `${x.toLocaleString('he-IL', { maximumFractionDigits: 2 })} ₪`;
function picksText(p: Picks): string {
  return p.map((a, s) => (a.length ? `${RULES.deck.suits[s].symbol}${a.map((c) => RULES.deck.cards[c]).join('/')}` : '')).filter(Boolean).join(' ');
}

// ---------------- personal data ----------------
interface Settings { budget: number; profile: Profile }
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

// ---------------- jobs ----------------
async function jobMorning(env: AppEnv, force = false) {
  const now = ilParts();
  if (!force && now.wd === 6) return { skipped: 'shabbat' };
  if (!force && (await getMeta<string | null>(env, 'morning_sent', null)) === now.date) return { skipped: 'already sent' };
  const { rec, reason } = await todaysRec(env, { create: true });
  if (!rec) return { skipped: reason };
  const last = await lastKnown(env);
  const nd = nextDraw({ no: last.no, date: last.date, time: last.time });
  const token = randomToken();
  const spec: TicketSpec = { game: rec.game, picks: rec.picks, stake: rec.stake, draws: rec.draws };
  await env.DB.prepare('INSERT INTO buy_tokens (token, payload, expires_at) VALUES (?, ?, ?)').bind(token, JSON.stringify(spec), Date.now() + TOKEN_TTL_MS).run();
  const ok = await push(env, 'morning', {
    title: '🔥 קלף חם – הטופס של היום',
    message: [
      `${rec.gameHe} · השקעה ${rec.stake} ₪`,
      `קלפים: ${picksText(rec.picks)}`,
      `הגרלה ${nd.no} – ${heSlot(nd)}`,
      `החזר צפוי: ${(rec.evPerShekel * 100).toFixed(1)}% (בממוצע חוזרים ${(rec.evPerShekel * rec.stake).toFixed(2)} ₪ מכל ${rec.stake} ₪)`,
      rec.biased ? 'מצב הטיה פעיל: הקלפים נבחרו לפי בדיקת ההוגנות.' : 'הקלפים נבחרו באקראי – אין קלף "חם" באמת.',
    ].join('\n'),
    priority: 3,
    actions: [{ action: 'http', label: 'קניתי ✓', url: `${env.PUBLIC_URL}/api/buy/${token}`, method: 'POST', clear: true }],
  });
  if (ok && !force) await setMeta(env, 'morning_sent', now.date); // a forced (test) push does not replace the real one
  return { sent: ok, token: force ? token : undefined };
}

async function jobSummary(env: AppEnv, force = false) {
  const now = ilParts();
  const today = now.date;
  const res = await env.DB.prepare('SELECT COUNT(*) AS n, SUM(net > 0) AS wins, COALESCE(SUM(net),0) AS won FROM ticket_results WHERE draw_date = ?').bind(today).first<{ n: number; wins: number; won: number }>();
  const startUtc = new Date(Date.now() - 36 * 3600e3).toISOString();
  const { results: bought } = await env.DB.prepare('SELECT cost, created_at FROM tickets WHERE created_at >= ?').bind(startUtc).all<{ cost: number; created_at: string }>();
  const spentToday = bought.filter((t) => ilParts(Date.parse(t.created_at)).date === today).reduce((s, t) => s + t.cost, 0);
  if (!force && !res?.n && !spentToday) return { skipped: 'no active tickets today' };
  const settings = await getSettings(env);
  const b = budgetState(await monthMoney(env, now.month), settings.budget);
  const net = (res?.won ?? 0) - spentToday;
  const ok = await push(env, 'summary', {
    title: 'קלף חם – סיכום היום',
    message: [
      `נבדקו ${res?.n ?? 0} טפסים, ${res?.wins ?? 0} זכו.`,
      `נטו היום: ${net >= 0 ? '+' : '−'}${fmtMoney(Math.abs(net))} (הוצאה ${fmtMoney(spentToday)}, זכיות ${fmtMoney(res?.won ?? 0)})`,
      `תקציב החודש: נשארו ${fmtMoney(b.remaining)} מתוך ${fmtMoney(settings.budget)}${b.locked ? ` · נעול ${fmtMoney(b.locked)}` : ''}`,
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
  if (!m || m.state !== 'pending') return;
  const r = (await tracked(env, 'draws', () => jobDraws(env, { quiet: true, strict: true }))) as { added?: number[]; error?: string };
  if (!r || r.error || !r.added) return; // retried on the next run
  const n = r.added.length;
  await push(env, 'migration', { title: 'קלף חם', message: `קלף חם – המעבר הושלם, ${n} הגרלות הושלמו`, priority: 3, tags: ['white_check_mark'] });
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
  if (cron === '10 * * * *') {
    if (now.hh < 9 || now.hh > 23) return;
    await tracked(env, 'draws', () => jobDraws(env));
    if (now.hh === 9) {
      await tracked(env, 'promos', () => jobPromos(env));
      await tracked(env, 'fairness', () => computeBias(env));
      await tracked(env, 'prune', () => pruneRolled(env));
      if (env.DB.nonEssentialAllowed) {
        await env.DB.prepare('DELETE FROM buy_tokens WHERE expires_at < ?').bind(Date.now() - 7 * 864e5).run();
        await env.DB.prepare("DELETE FROM push_log WHERE at < datetime('now', '-60 days')").run();
      }
    }
    if (now.wd === 0 && now.hh === 10) await tracked(env, 'rules', () => jobRules(env));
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
  if (path === '/api/fairness' && req.method === 'GET') return json(await getMeta(env, 'bias', null));
  if (path === '/api/health') {
    const keys = ['draws', 'promos', 'fairness', 'prune', 'rules', 'morning', 'summary'];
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
      const t = await createTicket(env, JSON.parse(row.payload) as TicketSpec, 'push', null);
      await env.DB.prepare('UPDATE buy_tokens SET ticket_id = ? WHERE token = ?').bind(t.id, token).run();
      if ((req.headers.get('content-type') ?? '').includes('form')) return page('נרשם ✓', `טופס #${t.id} נרשם להגרלה ${t.first_no}.`);
      return json({ ok: true, ticket: t });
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
    const { results: tickets } = await env.DB.prepare('SELECT * FROM tickets ORDER BY id DESC LIMIT 300').all<TicketRow>();
    const ids = tickets.map((t) => t.id);
    const results = ids.length ? (await env.DB.prepare(`SELECT * FROM ticket_results WHERE ticket_id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all()).results : [];
    const last = await lastKnown(env);
    return json({
      settings, months, budget: budgetState(cur, settings.budget), rec, recReason: reason,
      tickets: tickets.map((t) => ({ ...t, picks: JSON.parse(t.picks) })), results, lastNo: last?.no ?? 0,
    });
  }
  if (path === '/api/settings' && req.method === 'POST') {
    const b = (await req.json()) as Partial<Settings>;
    const cur = await getSettings(env);
    const budget = b.budget === undefined ? cur.budget : Math.round(Number(b.budget));
    const profile = b.profile ?? cur.profile;
    if (!(budget >= 0 && budget <= 100000)) return err('תקציב לא חוקי');
    if (!(profile in PROFILES)) return err('פרופיל לא חוקי');
    await setMeta(env, 'settings', { budget, profile });
    if (profile !== cur.profile) await env.DB.prepare('DELETE FROM meta WHERE k = ?').bind(`rec:${ilParts().date}`).run();
    return json({ ok: true, settings: { budget, profile } });
  }
  if (path === '/api/tickets' && req.method === 'POST') {
    const b = (await req.json()) as TicketSpec & { source?: string; note?: string };
    const source = ['manual', 'generator'].includes(b.source ?? '') ? b.source! : 'manual';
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
      prune: () => pruneRolled(env),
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
