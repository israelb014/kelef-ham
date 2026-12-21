// Lotto screens. Same design language as the Chance screens (cards, warm glow, rings), balls instead of cards.
// Honesty: every combination has the same chance. Numbers only change how many people you would share with.
import {
  LOTTO, N, S as NS, SYS_TYPES, POP_MEAN, isModern, formHe, validateLotto, ticketCost, ticketCombos, sysNumbers, lottoEv, expectedSharers,
  popularity, quietNums, randomTicket, cryptoRng, lottoTests, lottoSimulate, LOTTO_STRATEGIES, LOTTO_TESTS,
  type LottoForm, type LottoTicket, type SysType, type LottoTest,
} from '../../src/shared/lotto';
import { decodeLotto } from '../../src/shared/lotto-archive';
import type { LottoDraw } from '../../src/shared/lotto-parse';
import { ALPHA, pText } from '../../src/shared/stats';
import { ilToUtc, heSlot } from '../../src/shared/time';
import { api, getCode, type LottoPublic, type LottoTicketRow, type MeData, type ResultRow } from './api';
import { esc, money, pct, odds, dmy, ring, toast, tag, barChart, lineChart, balls, SIM_COLORS, ICONS } from './ui';

export interface LottoCtx {
  me: () => MeData | null; meError: () => string;
  render: () => void; loadMe: () => Promise<void>; codeDialog: () => void;
  loading: () => string; needCode: (what: string) => string;
}
let ctx: LottoCtx;
export const initLotto = (c: LottoCtx) => { ctx = c; };

export const HONEST = 'הסיכוי זהה. אם תזכה, סביר שתתחלק עם פחות אנשים.';
const MODERN_YEAR = Number(LOTTO.board.modernFrom.slice(0, 4));

// ---------------- state ----------------
export const L: {
  pub: LottoPublic | null; pubError: string; draws: LottoDraw[] | null; statsWin: number;
  gen: { form: LottoForm; double: boolean; tables: number; ticket: LottoTicket | null; source: 'manual' | 'generator'; pick: { nums: number[]; strong: number[] } };
  sim: ReturnType<typeof lottoSimulate> | null; simBudget: number; simThreshold: number;
  quiet: { nums: number[]; score: number } | null;
} = {
  pub: null, pubError: '', draws: null, statsWin: 500,
  gen: { form: 'regular', double: false, tables: 2, ticket: null, source: 'generator', pick: { nums: [], strong: [] } },
  sim: null, simBudget: 200, simThreshold: 20,
  quiet: null,
};

export async function loadLottoPublic() { try { L.pub = await api.lottoPublic(); L.pubError = ''; } catch (e) { L.pubError = (e as Error).message; console.warn(e); } }
let archP: Promise<void> | null = null;
/** Modern-format years only (6/37 + strong, from 2011): that is all the screens use. */
export function loadLottoArchive() {
  archP ??= api.lottoArchive(MODERN_YEAR).then((a) => { L.draws = decodeLotto(a.files, a.recent); }).catch((e) => { archP = null; throw e; });
  return archP;
}
export const needsArchive = (r: string) => ['stats', 'sim'].includes(r);

const jp = () => ({ first: L.pub?.next?.first ?? LOTTO.prizes.first.base, second: L.pub?.next?.second ?? LOTTO.prizes.second.base });
const mill = (x: number) => `${(x / 1e6).toLocaleString('he-IL', { maximumFractionDigits: 2 })} מיליון ₪`;
const num = (x: number, d = 0) => x.toLocaleString('he-IL', { maximumFractionDigits: d, minimumFractionDigits: d });
const evRange = (lo: number, hi: number) => `<span dir="ltr" style="unicode-bidi:isolate">${(lo * 100).toFixed(0)}–${(hi * 100).toFixed(0)}%</span>`;
const honest = () => `<p class="note">${HONEST}${L.pub?.bias.active ? ` בדיקת ההוגנות מצאה סטייה שחזרה בשני חלונות: ${esc(L.pub.bias.reasons.join(', '))}.` : ''}</p>`;
const firstWinners = (d: LottoDraw) => (d.w1 ?? d.reg?.[0].w ?? 0) + (d.w1d ?? d.dbl?.[0].w ?? 0);
const tierHe = (t: number) => LOTTO.tiers[t - 1]?.he ?? '';
const popTag = (score: number) => tag(`פופולריות ${score}/100`, score <= 10 ? 'good' : score >= 40 ? 'warn' : '');

function drawLine(d: LottoDraw) {
  const w = firstWinners(d);
  return `${d.first ? `פרס ראשון ${mill(d.first)} · ` : ''}${d.reg || d.w1 !== undefined ? (w ? `${w} זוכים בפרס הראשון` : 'אין זוכה בפרס הראשון, הקופה עוברת להגרלה הבאה') : ''}`;
}

// ---------------- home ----------------
export function lHome(): string {
  const p = L.pub;
  if (!p) return L.pubError ? `<h1 class="screen">לוטו</h1><div class="card"><p>${esc(L.pubError)}</p></div>` : ctx.loading();
  const last = p.draws[0], next = p.next, me = ctx.me(), b = me?.budget;
  const at = next?.closes ? ilToUtc(next.closes.slice(0, 10), next.closes.slice(11, 16)) : 0;
  let rec = '';
  if (!getCode()) rec = `<div class="card hot"><h2>טופס הלוטו של היום</h2><p class="muted">בימי הגרלה המנוע בוחר טופס לוטו רגיל עם צירופים שקטים שנכנס בתקציב. כדי לקבל אותו, עם תקציב ו"קניתי" – הזינו את הקוד האישי.</p><button class="btn primary" data-act="code">${ICONS.key} הזנת קוד</button></div>`;
  else if (!me) rec = ctx.meError() ? `<div class="card"><p>${esc(ctx.meError())}</p></div>` : '<div class="skeleton"></div>';
  else if (!me.lottoRec) rec = `<div class="card"><h2>טופס הלוטו של היום</h2><p class="muted">${esc(me.lottoRecReason ?? 'אין טופס לוטו כרגע.')}</p></div>`;
  else {
    const r = me.lottoRec;
    rec = `<div class="card hot">
      <div class="row between"><h2 style="margin:0">טופס הלוטו של היום</h2>${tag('צירופים שקטים', '', ICONS.shuffle)}</div>
      <div class="mid" style="margin:12px 0 6px">${esc(r.he)} · ${money(r.cost)}</div>
      ${r.ticket.tables.map((tb, i) => `<div class="ltable"><div class="row between wrap" style="gap:6px">${balls(tb.nums, tb.strong, { size: 34 })}${popTag(r.pop[i] ?? 0)}</div></div>`).join('')}
      <div class="grid2 small" style="margin-top:12px"><div><div class="muted">החזר צפוי אחרי מס</div><b class="num" style="font-size:20px">${pct(r.ev)}</b><div class="muted">טווח ${evRange(r.evLo, r.evHi)}</div></div><div><div class="muted">זוכים נוספים צפויים בפרס הראשון</div><b class="num" style="font-size:20px">${num(r.sharers, 2)}</b></div></div>
      ${honest()}
      <button class="btn primary block" data-act="l-buy-rec">${ICONS.check} קניתי את הטופס</button></div>`;
  }
  return `
    <h1 class="screen">ההגרלה האחרונה</h1>
    ${last ? `<p class="lede">לוטו ${last.no} · ${dmy(last.date)}${last.time ? ` · ${last.time}` : ''}</p>${balls(last.nums, [last.strong], { size: 42 })}<p class="small muted" style="margin:6px 0 0">${drawLine(last)}</p>` : ''}
    <div class="card" style="margin-top:18px"><div class="row between"><div><div class="muted small">ההגרלה הבאה${next ? ` · ${next.no}` : ''}</div><div class="countdown num" id="cd" data-at="${at}">--:--:--</div><div class="small muted">${next?.closes ? `סגירת מכירה ${heSlot({ date: next.closes.slice(0, 10), hm: next.closes.slice(11, 16) })}` : 'מועד ההגרלה עוד לא פורסם'}</div></div>
      ${b ? ring(1 - b.usedPct, money(b.remaining), 'נשאר החודש', 112) : ''}</div>
      ${next ? `<div class="grid2" style="margin-top:14px"><div><div class="muted small">פרס ראשון</div><div class="mid num">${mill(next.first)}</div></div><div><div class="muted small">בדאבל לוטו</div><div class="mid num">${mill(next.firstDouble)}</div></div></div>
      <p class="small muted" style="margin:8px 0 0">פרס שני ${money(next.second)} (בדאבל ${money(next.secondDouble)}).</p>` : ''}</div>
    ${rec}
    ${p.draws.length > 1 ? `<div class="card"><h2>הגרלות קודמות</h2>${p.draws.slice(1, 6).map((d) => `<div class="ltable"><div class="small muted">${d.no} · ${dmy(d.date)}${d.first ? ` · ${mill(d.first)}` : ''}</div>${balls(d.nums, [d.strong], { size: 28, anim: false })}</div>`).join('')}</div>` : ''}
    <p class="small muted">${p.total.toLocaleString('he-IL')} הגרלות לוטו בארכיון, ${p.detailed.toLocaleString('he-IL')} מהן עם פירוט זוכים וסכומים.</p>`;
}

// ---------------- engine ----------------
const EXAMPLES: { he: string; nums: number[] }[] = [
  { he: 'תאריכי לידה', nums: [3, 7, 12, 18, 24, 29] },
  { he: 'רצף בטופס', nums: [1, 2, 3, 4, 5, 6] },
];
export function lEngine(): string {
  const p = L.pub;
  if (!p) return `<h1 class="screen">המנוע</h1>${L.pubError ? `<div class="card"><p>${esc(L.pubError)}</p></div>` : ctx.loading()}`;
  const m = p.model, j = jp(), e = p.ev.regular, ed = p.ev.double;
  const next = p.next;
  L.quiet ??= (() => { const q = quietNums(cryptoRng); return { nums: q.nums, score: q.pop.score }; })();
  const sh = (score?: number) => expectedSharers(m, j.first, score).expected;
  const popRows = [{ he: 'צירוף שקט', nums: L.quiet.nums, score: L.quiet.score }, ...EXAMPLES.map((x) => ({ ...x, score: popularity(x.nums).score }))];
  const evRows = (double: boolean) => p.evTable.filter((r) => r.double === double).map((r) => `<tr><td>${esc(r.he)}</td><td class="num">${money(r.cost)}</td><td class="num">${pct(r.ev)}<div class="small muted">${evRange(r.evLo, r.evHi)}</div></td><td class="num">${odds(r.pFirst)}</td></tr>`).join('');
  const tables = Math.exp(m.volA + m.volB * Math.log(j.first));
  const aboveAlert = e.ev >= m.alertEv;
  return `
    <h1 class="screen">המנוע</h1>
    <p class="lede">בלוטו אי אפשר לשפר את הסיכוי. מה שמשתנה: גודל הקופה, סוג הטופס, ועם כמה אנשים תתחלק אם תזכה.</p>
    <div class="card hot">
      <div class="muted small">הקופה עכשיו${next ? ` · הגרלה ${next.no}` : ''}</div>
      <div class="big num" style="margin:6px 0">${mill(j.first)}</div>
      <div class="small muted">${next ? `בדאבל לוטו ${mill(next.firstDouble)} · ` : ''}פרס שני ${money(j.second)}</div>
      <div class="grid2" style="margin-top:14px"><div><div class="muted small">החזר צפוי אחרי מס</div><div class="mid num">${pct(e.ev)}</div><div class="small muted">טווח ${evRange(e.evLo, e.evHi)}</div></div>
        <div><div class="muted small">זוכים נוספים צפויים</div><div class="mid num">${num(e.sharers.expected, 2)}</div><div class="small muted">טווח <span dir="ltr" style="unicode-bidi:isolate">${num(e.sharers.lo, 2)}–${num(e.sharers.hi, 2)}</span></div></div></div>
      <p class="small muted" style="margin:12px 0 0">לוטו רגיל, 2 טבלאות (${money(e.cost)}): חוזרים בממוצע ${money(e.ev * e.cost, 2)}. בדאבל (${money(ed.cost)}): ${pct(ed.ev)}. ${aboveAlert ? tag('קופה משתלמת יחסית', 'warn', ICONS.flame) : ''}</p>
      <p class="small muted" style="margin:6px 0 0">אם תזכה בפרס הראשון, הסכום הצפוי אחרי חלוקה: ${money(e.firstShare)} (ברוטו).</p></div>

    <div class="card"><h2>מד פופולריות</h2>
      <div class="row" style="gap:14px;align-items:center">${ring(L.quiet.score / 100, String(L.quiet.score), 'מתוך 100', 104)}<div style="min-width:0"><div class="muted small">צירוף שקט לדוגמה</div>${balls(L.quiet.nums, [], { size: 28 })}<button class="chip" data-act="l-quiet-ex">${ICONS.shuffle} צירוף אחר</button></div></div>
      <p class="small muted">ציון 0 = צירוף שכמעט אף אחד לא ממלא. ציון גבוה = תאריכים, רצפים, צורות בטופס וכפולות. כמה אנשים ימלאו את אותו צירוף משנה רק את חלוקת הפרס.</p>
      <div class="scroll-x"><table class="lt"><thead><tr><th>צירוף</th><th>ציון</th><th>זוכים נוספים צפויים</th></tr></thead><tbody>
        ${popRows.map((r) => `<tr><td>${esc(r.he)}<div class="small muted" dir="ltr" style="text-align:right">${r.nums.join(' · ')}</div></td><td class="num">${r.score}</td><td class="num">${num(sh(r.score), 2)}</td></tr>`).join('')}
        <tr><td>צירוף ממוצע</td><td class="num">${POP_MEAN}</td><td class="num">${num(sh(), 2)}</td></tr></tbody></table></div>
      ${honest()}</div>

    <div class="card"><h2>החזר צפוי לכל סוג טופס</h2>
      <p class="small muted">כמה אחוז מכל ₪ חוזר בממוצע בקופה הנוכחית, אחרי מס ואחרי חלוקה צפויה של הפרסים הגדולים. הטופס הקטן מכל סוג. שום טופס לא מחזיר יותר ממה שהוא עולה.</p>
      <div class="scroll-x"><table class="lt"><thead><tr><th>טופס</th><th>מחיר</th><th>החזר</th><th>פרס ראשון</th></tr></thead><tbody>${evRows(false)}</tbody></table></div>
      <details style="margin-top:12px"><summary class="muted">דאבל לוטו (כל הפרסים פי 2, המחיר פי 2)</summary><div class="scroll-x"><table class="lt"><thead><tr><th>טופס</th><th>מחיר</th><th>החזר</th><th>פרס ראשון</th></tr></thead><tbody>${evRows(true)}</tbody></table></div></details>
      <p class="small muted">ההבדלים בין השורות (עשיריות האחוז) הם רעש של הצירופים שנבחרו לחישוב, לא יתרון של סוג טופס. בטופס שיטתי כל צירוף הוא טבלה רגילה, ולכן ההחזר לכל ₪ כמעט זהה. מה שמשתנה: יותר צירופים, יותר כסף, יותר זכיות קטנות.</p></div>

    <div class="card"><h2>מדרגות הפרסים</h2>
      <div class="scroll-x"><table class="lt"><thead><tr><th>ניחוש</th><th>סיכוי לטבלה</th><th>פרס צפוי</th><th>אחרי מס</th></tr></thead><tbody>
        ${e.tiers.map((t, i) => `<tr><td>${esc(t.he)}</td><td class="num">${odds(p.tierP[i])}</td><td class="num">${money(t.gross)}</td><td class="num">${money(t.net)}</td></tr>`).join('')}</tbody></table></div>
      <p class="small muted">פרס ראשון ושני: הקופה הנוכחית מחולקת במספר הזוכים הצפוי. מדרגות 3–8: ממוצע הסכומים בפועל בשנתיים האחרונות${j.first >= LOTTO.prizes.first.cap ? ', ועוד 50% כי הקופה בתקרה' : ''}.</p></div>

    <div class="card"><h2>איך זה מוערך</h2>
      <div class="stack small">
        <p style="margin:0"><b>כמה טבלאות נמכרות.</b> <span class="muted">במדרגות הקטנות (3–4 ניחושים) יש אלפי זוכים בכל הגרלה. מספר הזוכים חלקי הסיכוי = מספר הטבלאות שנמכרו. ב-${m.n.toLocaleString('he-IL')} הגרלות (${dmy(m.from)}–${dmy(m.to)}) נמדד הקשר בין גודל הקופה למכירות. בקופה של היום: כ-${num(tables / 1e6, 1)} מיליון טבלאות.</span></p>
        <p style="margin:0"><b>כיול על זוכים אמיתיים.</b> <span class="muted">לפי המכירות המשוערות היו צפויים ${num(m.calib.predicted, 1)} זוכים בפרס הראשון בכל ההגרלות האלה. בפועל היו ${m.calib.actual} (יחס ${num(m.calib.ratio, 2)}, טווח 95%: ${num(m.calib.lo, 2)}–${num(m.calib.hi, 2)}). ההערכה של המתחלקים מוכפלת ביחס הזה, והטווח שלו (ועוד הפיזור של המכירות) הוא טווח ההחזר.</span></p>
        <p style="margin:0"><b>פופולריות.</b> <span class="muted">בהגרלות שבהן יצא צירוף "פופולרי" יש יותר זוכים ב-4 ניחושים מהצפוי: ${num(m.popBeta * 100, 2)}% לכל נקודת ציון (±${num(m.popBetaSe * 100, 2)}%). זה משנה את מספר המתחלקים, לא את הסיכוי לזכות.</span></p>
        <p style="margin:0"><b>התראת קופה.</b> <span class="muted">אוטומטית: כשההחזר לכל ₪ מעל ${pct(m.alertEv)} (הרבע העליון בשנה האחרונה). עכשיו: ${pct(e.ev)}. אפשר לקבוע סכום משלך במסך "כסף".</span></p>
      </div>
      <p class="small muted">מקור: <a href="${LOTTO.source.howToPlay}" target="_blank" rel="noopener">איך משחקים לוטו</a>, נבדק ${dmy(LOTTO.source.checkedAt)}. מס לפי מחשבון המס של מפעל הפיס.</p></div>

    <div class="card"><h2>מצב הטיה</h2>
      ${p.bias.active ? `<p>${tag('פעיל', 'warn', ICONS.alert)} נמצאה סטייה מובהקת שחזרה גם בחלון נפרד: ${esc(p.bias.reasons.join(', '))}.</p>` : `<p>${tag('כבוי', 'good', ICONS.shield)} המחולל בוחר צירופים שקטים באקראי. שום מספר לא "חם".</p>`}
      <p class="small muted">${LOTTO_TESTS} מבחני הוגנות רצים על ${p.bias.n.toLocaleString('he-IL')} הגרלות במבנה של היום (6 מתוך 37 + חזק), בחלון ישן ובשליש החדש בנפרד. מצב הטיה נדלק רק אם אותו מבחן יוצא p&lt;0.001 (אחרי Bonferroni) בשניהם. הפירוט במסך הסטטיסטיקה.</p></div>`;
}

// ---------------- stats ----------------
function lFairness(tests: LottoTest[], title: string) {
  const minAdj = Math.min(...tests.map((t) => t.pAdj));
  const level = minAdj < ALPHA ? 'bias' : minAdj < 0.05 ? 'watch' : 'ok';
  const text = level === 'bias' ? 'נמצאה סטייה חריגה מאוד. היא תחשב אמיתית רק אם תחזור בחלון זמן נפרד.'
    : level === 'watch' ? `יש סטייה קטנה, אבל בבדיקה של ${LOTTO_TESTS} מבחנים יחד זה עדיין בגדר מקרי.` : 'ההגרלות נראות אקראיות לגמרי. שום מספר לא "חם" באמת.';
  return `<div class="card"><div class="row between"><h3>${esc(title)}</h3>${tag(level === 'ok' ? 'אקראי' : level === 'watch' ? 'בגבול המקרי' : 'סטייה', level === 'ok' ? 'good' : 'warn', level === 'ok' ? ICONS.shield : ICONS.alert)}</div>
    <p style="margin:4px 0 10px">${text}</p>
    <div class="scroll-x"><table><thead><tr><th>מבחן</th><th style="text-align:center">p</th><th style="text-align:center">אחרי תיקון</th></tr></thead><tbody>
      ${tests.map((t) => `<tr><td>${esc(t.he)}</td><td class="num" style="text-align:center">${pText(t.p)}</td><td class="num" style="text-align:center;${t.pAdj < ALPHA ? 'color:var(--bad);font-weight:800' : t.pAdj < 0.05 ? 'color:var(--flame)' : ''}">${pText(t.pAdj)}</td></tr>`).join('')}</tbody></table></div>
    <p class="small muted" style="margin:8px 0 0">המספרים הם p-value: הסיכוי לראות סטייה כזאת בהגרלה הוגנת. כי בודקים ${LOTTO_TESTS} מבחנים יחד (תיקון Bonferroni), ה-p מוכפל ב-${LOTTO_TESTS}, וסטייה נחשבת חריגה באמת רק מתחת ל-0.001 אחרי התיקון. מספר גדול = אין שום סימן להטיה.</p></div>`;
}

export function lStats(): string {
  if (!L.draws) return `<h1 class="screen">סטטיסטיקה</h1>${ctx.loading()}`;
  const modern = L.draws.filter(isModern);
  const n = modern.length, w = Math.min(n, L.statsWin || n), win = modern.slice(n - w);
  const nc = new Array(N).fill(0), sc = new Array(NS).fill(0);
  for (const d of win) { d.nums.forEach((x) => nc[x - 1]++); sc[d.strong - 1]++; }
  const nLabels = Array.from({ length: N }, (_, i) => String(i + 1)), sLabels = Array.from({ length: NS }, (_, i) => String(i + 1));
  const expN = (w * 6) / N, expS = w / NS;
  // draws since each number appeared (all modern draws)
  const sinceN = nLabels.map((_, k) => { for (let i = n - 1; i >= 0; i--) if (modern[i].nums.includes(k + 1)) return n - 1 - i; return n; });
  const sinceS = sLabels.map((_, k) => { for (let i = n - 1; i >= 0; i--) if (modern[i].strong === k + 1) return n - 1 - i; return n; });
  const cell = (label: number, v: number, max: number) => `<span class="c" style="background:rgba(255,90,31,${(0.08 + 0.8 * (v / Math.max(1, max))).toFixed(2)})" title="${label}: ${v} הגרלות"><span class="muted" style="font-weight:600">${label}</span><br>${v}</span>`;
  const maxN = Math.max(...sinceN), maxS = Math.max(...sinceS);
  // jackpot history
  const hist = modern.filter((d) => d.first);
  // one point per group of draws (the highest jackpot in the group), so the line stays thin and readable
  const per = Math.max(1, Math.ceil(hist.length / 240));
  const groups = Array.from({ length: Math.ceil(hist.length / per) }, (_, i) => hist.slice(i * per, (i + 1) * per));
  const jpChart = hist.length > 2 ? lineChart([{ name: 'פרס ראשון', points: groups.map((g) => Math.max(...g.map((d) => d.first!))) }], groups.map((g) => dmy(g[g.length - 1].date)), { yFmt: (v) => `${Math.round(v / 1e6)}M`, aria: 'גודל הפרס הראשון לאורך זמן', legend: false }) : '';
  const won = hist.filter((d) => d.reg && firstWinners(d) > 0).length;
  const capHits = hist.filter((d) => (d.first ?? 0) >= LOTTO.prizes.first.cap).length;
  return `
    <h1 class="screen">סטטיסטיקה</h1>
    <p class="lede">מה יצא בעבר, רק במבנה של היום (6 מתוך 37 + חזק, מ-${dmy(LOTTO.board.modernFrom)}). מעניין לראות – אבל כל הגרלה מתחילה מאפס, וזה לא משנה את הסיכוי של אף מספר.</p>
    <div class="seg" role="group" aria-label="חלון זמן" style="margin-bottom:14px">${[[50, '50 אחרונות'], [500, '500 אחרונות'], [0, `הכל (${n.toLocaleString('he-IL')})`]].map(([v, l]) => `<button data-act="l-win" data-v="${v}" aria-pressed="${L.statsWin === v}">${l}</button>`).join('')}</div>
    <div class="card"><div class="row between"><h3>המספרים <span dir="ltr" style="unicode-bidi:isolate">1–37</span></h3><span class="small muted">הקו המקווקו = הצפוי (${expN.toFixed(expN < 100 ? 1 : 0)})</span></div>
      ${barChart(nc, expN, nLabels, { gap: 1, h: 130, showLabel: (i) => i === 0 || (i + 1) % 5 === 0, aria: 'תדירות לפי מספר', fmt: (v) => `${v} פעמים (${pct(v / w)})` })}</div>
    <div class="card"><div class="row between"><h3>המספר החזק <span dir="ltr" style="unicode-bidi:isolate">1–7</span></h3><span class="small muted">הצפוי: ${expS.toFixed(expS < 100 ? 1 : 0)}</span></div>
      ${barChart(sc, expS, sLabels, { aria: 'תדירות לפי מספר חזק', fmt: (v) => `${v} פעמים (${pct(v / w)})` })}</div>
    <div class="card"><h2>הגרלות מאז שהמספר יצא</h2><p class="small muted">כמה הגרלות עברו מאז שכל מספר עלה בפעם האחרונה, בסידור של הטופס. כהה יותר = יותר זמן.</p>
      <div class="heat n37">${sinceN.map((v, i) => cell(i + 1, v, maxN)).join('')}</div>
      <h3 style="margin-top:14px">המספר החזק</h3><div class="heat n37">${sinceS.map((v, i) => cell(i + 1, v, maxS)).join('')}</div></div>
    <h2 style="margin-top:22px">בדיקת הוגנות</h2>
    ${lFairness(lottoTests(win), w === n ? `כל ההגרלות במבנה של היום (${n.toLocaleString('he-IL')})` : `${w.toLocaleString('he-IL')} ההגרלות האחרונות`)}
    ${jpChart ? `<div class="card"><h2>גודל הפרס הראשון</h2><p class="small muted">הקופה המוכרזת בכל הגרלה מאז ${dmy(hist[0].date)}. היא גדלה כשאין זוכה וחוזרת ל-${mill(LOTTO.prizes.first.base)} אחרי זכייה.${per > 1 ? ` כל נקודה = הקופה הגבוהה ב-${per} הגרלות רצופות.` : ''}</p>${jpChart}
      <p class="small muted">${won.toLocaleString('he-IL')} הגרלות עם זוכה בפרס הראשון מתוך ${hist.length.toLocaleString('he-IL')}${capHits ? ` · ${capHits} הגרלות בתקרה (${mill(LOTTO.prizes.first.cap)})` : ''}.</p></div>` : ''}`;
}

// ---------------- generator ----------------
const pastSet = () => (L.draws ? new Set(L.draws.map((d) => [...d.nums].sort((a, b) => a - b).join(','))) : undefined);
const formLimit = (g = L.gen) => g.form === 'regular' ? { nums: 6, strong: 1 } : { nums: Math.max(...sysNumbers(g.form)), strong: LOTTO.forms.system.types[g.form].strongs };
const maxTables = (double: boolean) => (double ? LOTTO.forms.double : LOTTO.forms.regular).tableMax;
function generate(quiet: boolean) {
  const g = L.gen;
  g.ticket = randomTicket(g.form, g.double, g.form === 'regular' ? g.tables : 1, cryptoRng, quiet, pastSet());
  g.source = 'generator';
}

export function lGen(): string {
  const g = L.gen;
  if (!g.ticket) generate(true);
  const t = { ...g.ticket!, double: g.double };
  const problem = validateLotto(t);
  const model = L.pub?.model;
  const ev = !problem && model ? lottoEv(t, jp(), model) : null;
  const past = pastSet();
  const lim = formLimit();
  const pk = g.pick;
  const pkScore = pk.nums.length === 6 ? popularity(pk.nums, past) : null;
  const pkOk = pk.nums.length >= (g.form === 'regular' ? 6 : Math.min(...sysNumbers(g.form as SysType))) && pk.strong.length === lim.strong;
  const tablesRow = t.tables.map((tb, i) => {
    const pop = tb.nums.length === 6 ? popularity(tb.nums, past) : null;
    return `<div class="ltable"><div class="row between" style="align-items:flex-start"><div>${balls(tb.nums, tb.strong, { size: tb.nums.length > 8 ? 26 : 30 })}</div>${t.form === 'regular' && t.tables.length > 1 ? `<button class="icon-btn" style="width:36px;height:36px;flex:none" data-act="l-rm" data-v="${i}" aria-label="הסרת טבלה ${i + 1}">${ICONS.x}</button>` : ''}</div>
      ${pop ? `<div class="row wrap" style="gap:6px">${popTag(pop.score)}${pop.reasons.map((r) => `<span class="small muted">${esc(r)}</span>`).join(' · ')}</div>` : `<div class="small muted">${ticketCombos({ form: t.form, double: t.double, tables: [tb] }).toLocaleString('he-IL')} צירופים</div>`}</div>`;
  }).join('');
  return `
    <h1 class="screen">מחולל</h1>
    <p class="lede">בוחרים סוג טופס, והמחולל ממלא צירופים שקטים – כאלה שמעט אנשים ממלאים. אפשר גם לבחור מספרים בעצמך ולבדוק אותם.</p>
    <div class="card"><h3>טופס</h3>
      <div class="seg" role="group" aria-label="רגיל או דאבל" style="margin-bottom:10px"><button data-act="l-double" data-v="0" aria-pressed="${!g.double}">רגיל · 3 ₪ לטבלה</button><button data-act="l-double" data-v="1" aria-pressed="${g.double}">דאבל · 6 ₪</button></div>
      <div class="chips"><button class="chip" data-act="l-form" data-v="regular" aria-pressed="${g.form === 'regular'}">טבלאות</button>${SYS_TYPES.map((s) => `<button class="chip" data-act="l-form" data-v="${s}" aria-pressed="${g.form === s}">${esc(LOTTO.forms.system.types[s].he)}</button>`).join('')}</div>
      ${g.form === 'regular' ? `<h3 style="margin-top:12px">מספר טבלאות</h3><div class="chips">${Array.from({ length: maxTables(g.double) / 2 }, (_, i) => (i + 1) * 2).map((v) => `<button class="chip" data-act="l-tables" data-v="${v}" aria-pressed="${g.tables === v}">${v}</button>`).join('')}</div>`
        : `<p class="small muted" style="margin:8px 0 0">${esc(LOTTO.forms.system.types[g.form].he)}: ${sysNumbers(g.form).join(' או ')} מספרים ו-${lim.strong} ${lim.strong > 1 ? 'מספרים חזקים' : 'מספר חזק'}. כל הצירופים של 6 מתוכם נכנסים לטופס.</p>`}
      <div class="row" style="margin-top:12px"><button class="btn primary" style="flex:1" data-act="l-quiet">${ICONS.shuffle} צירופים שקטים</button><button class="btn" data-act="l-random">אקראי</button></div></div>
    <div class="card hot"><div class="row between"><h2 style="margin:0">${esc(formHe(t))}</h2>${tag(g.source === 'generator' ? 'מהמחולל' : 'בחירה שלך')}</div>
      <div style="margin-top:10px">${tablesRow}</div>
      ${problem ? `<p class="muted">${esc(problem)}</p>` : `
      <div class="grid2" style="margin-top:12px"><div><div class="muted small">מחיר</div><div class="mid num">${money(ticketCost(t))}</div><div class="small muted">${ticketCombos(t).toLocaleString('he-IL')} צירופים × ${t.double ? 6 : 3} ₪</div></div>
        <div><div class="muted small">החזר צפוי אחרי מס</div><div class="mid num">${ev ? pct(ev.ev) : '—'}</div><div class="small muted">${ev ? `טווח ${evRange(ev.evLo, ev.evHi)}` : 'ממתין לנתונים'}</div></div></div>
      ${ev ? `<p class="small muted">בקופה של ${mill(jp().first)}: זוכים נוספים צפויים בפרס הראשון ${num(ev.sharers.expected, 2)}. סיכוי לפרס הראשון ${odds(ev.pFirst)}, לזכייה כלשהי ${odds(ev.pAny)}.</p>` : ''}`}
      ${honest()}
      <button class="btn primary block" data-act="l-save" ${problem ? 'disabled' : ''}>${ICONS.check} שמור כטופס שקניתי</button>
      ${getCode() ? '' : '<p class="small muted">כדי לשמור טפסים צריך קוד אישי.</p>'}</div>
    <div class="card"><div class="row between"><h2 style="margin:0">המספרים שלך</h2><button class="chip" data-act="l-pclear">ניקוי</button></div>
      <p class="small muted">בחרו ${g.form === 'regular' ? '6 מספרים ומספר חזק' : `${sysNumbers(g.form).join(' או ')} מספרים ו-${lim.strong} חזקים`}. נבחרו ${pk.nums.length} ו-${pk.strong.length}.</p>
      <div class="numpick" role="group" aria-label="מספרים 1 עד 37">${Array.from({ length: N }, (_, i) => i + 1).map((x) => `<button data-act="l-pn" data-v="${x}" aria-pressed="${pk.nums.includes(x)}">${x}</button>`).join('')}</div>
      <h3 style="margin-top:12px">מספר חזק</h3>
      <div class="numpick strongs" role="group" aria-label="מספר חזק 1 עד 7">${Array.from({ length: NS }, (_, i) => i + 1).map((x) => `<button data-act="l-ps" data-v="${x}" aria-pressed="${pk.strong.includes(x)}">${x}</button>`).join('')}</div>
      ${pkScore ? `<div class="row" style="gap:16px;margin-top:14px">${ring(pkScore.score / 100, String(pkScore.score), 'פופולריות', 104)}<div class="small">${pkScore.reasons.length ? pkScore.reasons.map((r) => `<div>${esc(r)}</div>`).join('') : '<div class="muted">אין דפוס פופולרי בולט.</div>'}${model ? `<div class="muted" style="margin-top:6px">זוכים נוספים צפויים: ${num(expectedSharers(model, jp().first, pkScore.score).expected, 2)} (בצירוף ממוצע ${num(expectedSharers(model, jp().first).expected, 2)})</div>` : ''}</div></div>${honest()}` : ''}
      <button class="btn block" style="margin-top:12px" data-act="l-padd" ${pkOk ? '' : 'disabled'}>${ICONS.plus} ${g.form === 'regular' ? 'הוספה כטבלה לטופס' : 'שימוש במספרים בטופס'}</button></div>`;
}

// ---------------- tickets ----------------
export const isLottoTicket = (t: { lottery?: string; game: string }) => t.lottery === 'lotto' || t.game === 'lotto';

function lTicket(t: LottoTicketRow, results: ResultRow[]): string {
  const res = results.filter((r) => r.ticket_id === t.id).sort((a, b) => a.draw_no - b.draw_no);
  const drawsByNo = new Map((L.pub?.draws ?? []).map((d) => [d.no, d]));
  const items: string[] = [];
  for (let i = 0; i < t.draws; i++) {
    const no = t.first_no + i, r = res.find((x) => x.draw_no === no), d = drawsByNo.get(no);
    if (!r) { items.push(`<div class="row between small"><span>הגרלה ${no}</span>${tag('ממתין')}</div>`); continue; }
    items.push(`<div><div class="row between small"><span>הגרלה ${no}</span>${r.gross > 0 ? tag(`${tierHe(r.hits)} · ${money(r.net)}`, 'good', ICONS.check) : tag('בלי זכייה')}</div>
      ${d ? balls(d.nums, [d.strong], { size: 24, anim: false }) : ''}${r.gross > 0 ? `<div class="small muted">ברוטו ${money(r.gross)} · נטו אחרי מס ${money(r.net)}</div>` : ''}</div>`);
  }
  const lastDrawn = res.length ? drawsByNo.get(res[res.length - 1].draw_no) : undefined;
  const won = res.reduce((s, r) => s + r.net, 0);
  return `<div class="card"><div class="row between"><div><b>${esc(formHe(t.picks))}</b> <span class="muted small">#${t.id} · ${new Date(t.created_at).toLocaleDateString('he-IL')} · ${t.source === 'generator' ? 'מהמחולל' : 'ידני'}</span></div><button class="icon-btn" style="width:38px;height:38px" data-act="t-del" data-v="${t.id}" aria-label="מחיקת טופס ${t.id}">${ICONS.trash}</button></div>
    <div style="margin:8px 0">${t.picks.tables.map((tb) => balls(tb.nums, tb.strong, { size: 26, anim: false, drawn: lastDrawn ? { nums: lastDrawn.nums, strong: lastDrawn.strong } : undefined })).join('')}</div>
    <div class="small muted">${money(t.cost)} · ${ticketCombos(t.picks).toLocaleString('he-IL')} צירופים${t.draws > 1 ? ` × ${t.draws} הגרלות` : ''} · החזר צפוי ${pct(t.ev)}</div>
    <div class="stack" style="margin-top:10px">${items.join('')}</div>
    ${res.length ? `<div class="small" style="margin-top:8px">סה"כ זכיות: <b>${money(won)}</b></div>` : ''}</div>`;
}

export function lTickets(): string {
  if (!getCode()) return `<h1 class="screen">הטפסים שלי</h1>${ctx.needCode('הטפסים שלך')}`;
  const me = ctx.me();
  if (!me) return `<h1 class="screen">הטפסים שלי</h1>${ctx.loading()}`;
  const mine = me.tickets.filter(isLottoTicket) as unknown as LottoTicketRow[];
  const other = me.tickets.length - mine.length;
  return `<h1 class="screen">הטפסים שלי</h1>
    <p class="lede">טפסי הלוטו נבדקים אוטומטית אחרי כל הגרלה, וזכייה מגיעה בהתראה.${other ? ` יש גם ${other === 1 ? "טופס צ'אנס אחד" : `${other} טפסי צ'אנס`} – עוברים במתג למעלה.` : ''}</p>
    <a class="btn block" href="#/gen" style="text-decoration:none;color:inherit;margin-bottom:14px">${ICONS.plus} הוספת טופס לוטו</a>
    ${mine.length ? mine.map((t) => lTicket(t, me.results)).join('') : '<div class="card"><p class="muted">עוד אין טפסי לוטו. טופס נוסף מהמחולל או מטופס הלוטו של היום.</p></div>'}`;
}

// ---------------- money (extra cards; the shared budget stays in main) ----------------
export function byGameCard(me: MeData): string {
  if (!me.byGame?.length) return '';
  const he = { chance: "צ'אנס", lotto: 'לוטו' } as const;
  return `<div class="card"><h2>החודש לפי משחק</h2><div class="scroll-x"><table class="lt"><thead><tr><th>משחק</th><th>טפסים</th><th>הוצאה</th><th>זכיות</th></tr></thead><tbody>
    ${me.byGame.map((g) => `<tr><td>${he[g.lottery] ?? esc(g.lottery)}</td><td class="num">${g.tickets}</td><td class="num">${money(g.spent)}</td><td class="num">${money(g.won)}</td></tr>`).join('')}</tbody></table></div>
    <p class="small muted">תקציב אחד לשני המשחקים. טופס הלוטו של היום נבחר רק אם הוא נכנס במה שנשאר אחרי הצ'אנס.</p></div>`;
}

export function alertCard(me: MeData): string {
  const cur = me.settings.lottoAlert ?? null;
  const m = L.pub?.model;
  return `<div class="card"><h2>התראת קופה בלוטו</h2>
    <form data-form="l-alert">
      <label class="row" style="gap:10px;margin-bottom:8px"><input type="radio" name="mode" value="auto" ${cur === null ? 'checked' : ''} style="width:20px;height:20px"><span><b>אוטומטי</b><div class="small muted">כשההחזר לכל ₪ ברבע העליון של השנה האחרונה${m ? ` (מעל ${pct(m.alertEv)})` : ''}${L.pub ? `. עכשיו: ${pct(L.pub.ev.regular.ev)}` : ''}.</div></span></label>
      <label class="row" style="gap:10px;margin-bottom:10px"><input type="radio" name="mode" value="custom" ${cur !== null ? 'checked' : ''} style="width:20px;height:20px"><span><b>כשהפרס הראשון מעל</b></span></label>
      <div class="row"><input name="m" type="number" min="1" max="100" step="0.5" inputmode="decimal" value="${cur !== null ? cur / 1e6 : 20}" aria-label="סף הפרס הראשון במיליוני שקלים" style="flex:1;background:var(--ink);border:1px solid var(--line);border-radius:14px;padding:12px;font-size:18px"><span class="muted">מיליון ₪</span><button class="btn primary">שמירה</button></div>
    </form>
    <p class="small muted">ההתראה מגיעה פעם אחת לכל הגרלה. קופה גדולה לא משנה את הסיכוי לזכות, רק כמה שווה הזכייה.</p></div>`;
}

// ---------------- simulator ----------------
export function lSim(): string {
  if (!L.draws) return `<h1 class="screen">סימולטור</h1>${ctx.loading()}`;
  const s = L.sim;
  const detailed = L.draws.filter((d) => d.reg && d.dbl && d.first);
  let body = '';
  if (s && s.series[0]?.points.length) {
    const sorted = [...detailed].sort((a, b) => a.date.localeCompare(b.date));
    const every = Math.max(1, Math.floor(sorted.length / 200));
    const labels = s.series[0].points.map((_, i) => dmy(sorted[Math.min(sorted.length - 1, i * every)]?.date ?? ''));
    body = `<div class="card">${lineChart(s.series.map((x) => ({ name: x.he, points: x.points })), labels)}
      <div class="scroll-x"><table class="lt" style="margin-top:12px"><thead><tr><th>אסטרטגיה</th><th>הוצאה</th><th>זכיות</th><th>החזר</th></tr></thead><tbody>${s.series.map((x, k) => `<tr><td style="white-space:normal"><span style="display:inline-block;width:10px;height:3px;border-radius:2px;background:${SIM_COLORS[k]};vertical-align:middle;margin-inline-end:6px"></span>${esc(x.he)}<div class="small muted">${x.tickets.toLocaleString('he-IL')} טפסים · הגדולה ${money(Math.round(x.best))}</div></td><td class="num">${money(Math.round(x.spent))}</td><td class="num">${money(Math.round(x.won))}</td><td class="num">${x.spent ? pct(x.won / x.spent) : '—'}</td></tr>`).join('')}</tbody></table></div>
      <p class="note">כל האסטרטגיות מפסידות לאורך זמן. הפרסים הם הסכומים האמיתיים של כל הגרלה, ופרס ראשון או שני מתחלק עם הזוכים האמיתיים. ${HONEST} סף הקופה רק בוחר הגרלות עם החזר צפוי גבוה יותר, שעדיין נמוך מ-100%.</p></div>`;
  }
  return `<h1 class="screen">סימולטור</h1>
    <p class="lede">כל אסטרטגיה משחקת על ${detailed.length.toLocaleString('he-IL')} הגרלות עם פירוט פרסים (${detailed[0] ? dmy(detailed[0].date) : ''} עד היום): טופס של 2 טבלאות בכל הגרלה, עם אותו תקציב חודשי.</p>
    <div class="card"><form data-form="l-sim"><div class="grid2"><label class="field" style="margin:0"><span class="small muted">תקציב חודשי (₪)</span><input name="budget" type="number" min="6" step="1" value="${L.simBudget}"></label>
      <label class="field" style="margin:0"><span class="small muted">רק כשהקופה מעל (מיליון ₪)</span><input name="thr" type="number" min="1" max="100" step="0.5" value="${L.simThreshold}"></label></div>
      <button class="btn primary block" style="margin-top:12px">${ICONS.sim} הרצה</button></form>
      <p class="small muted">${Object.values(LOTTO_STRATEGIES).map((x) => `${esc(x.he)}: ${esc(x.desc)}`).join('. ')}.</p></div>
    ${body}`;
}

// ---------------- actions ----------------
async function save(ticket: LottoTicket, source: 'manual' | 'generator') {
  if (!getCode()) { ctx.codeDialog(); return; }
  try {
    const r = await api.addLottoTicket(ticket, source);
    toast(`נשמר ✓ טופס #${r.ticket.id} להגרלה ${r.ticket.first_no}`);
    await ctx.loadMe(); ctx.render();
  } catch (e) { toast((e as Error).message); }
}

/** Returns true if the action was a Lotto action. */
export async function lottoClick(act: string, v: string): Promise<boolean> {
  const g = L.gen;
  switch (act) {
    case 'l-win': L.statsWin = Number(v); break;
    case 'l-buy-rec': { const r = ctx.me()?.lottoRec; if (r) await save(r.ticket, 'generator'); return true; }
    case 'l-quiet-ex': L.quiet = null; break;
    case 'l-double':
      g.double = v === '1';
      if (g.tables > maxTables(g.double)) g.tables = maxTables(g.double);
      if (g.ticket) { g.ticket = { ...g.ticket, double: g.double }; if (g.ticket.form === 'regular' && g.ticket.tables.length > maxTables(g.double)) g.ticket.tables = g.ticket.tables.slice(0, maxTables(g.double)); }
      break;
    case 'l-form': g.form = v as LottoForm; g.pick = { nums: [], strong: [] }; generate(true); break;
    case 'l-tables': g.tables = Number(v); generate(true); break;
    case 'l-quiet': generate(true); break;
    case 'l-random': generate(false); break;
    case 'l-rm': if (g.ticket) { g.ticket = { ...g.ticket, tables: g.ticket.tables.filter((_, i) => i !== Number(v)) }; g.source = 'manual'; } break;
    case 'l-save': if (g.ticket) await save({ ...g.ticket, double: g.double }, g.source); return true;
    case 'l-pclear': g.pick = { nums: [], strong: [] }; break;
    case 'l-pn': case 'l-ps': {
      const x = Number(v), key = act === 'l-pn' ? 'nums' : 'strong', a = g.pick[key], lim = formLimit()[key];
      if (a.includes(x)) g.pick[key] = a.filter((y) => y !== x);
      else if (lim === 1 && key === 'strong') g.pick.strong = [x];
      else if (a.length >= lim) { toast(key === 'nums' ? `עד ${lim} מספרים` : `עד ${lim} מספרים חזקים`); return true; }
      else g.pick[key] = [...a, x].sort((p, q) => p - q);
      break;
    }
    case 'l-padd': {
      const tb = { nums: [...g.pick.nums], strong: [...g.pick.strong] };
      if (g.form === 'regular') {
        const cur = g.ticket?.form === 'regular' ? g.ticket.tables : [];
        if (cur.length >= maxTables(g.double)) { toast(`עד ${maxTables(g.double)} טבלאות`); return true; }
        // replace a generated table first, so the form stays a valid even size when possible
        const tables = g.source === 'generator' ? [tb, ...cur.slice(1)] : [...cur, tb];
        g.ticket = { form: 'regular', double: g.double, tables };
      } else g.ticket = { form: g.form, double: g.double, tables: [tb] };
      g.source = 'manual'; g.pick = { nums: [], strong: [] };
      break;
    }
    default: return false;
  }
  ctx.render();
  return true;
}

export async function lottoSubmit(kind: string, data: FormData): Promise<boolean> {
  if (kind === 'l-sim') {
    L.simBudget = Math.max(6, Number(data.get('budget')) || 200);
    L.simThreshold = Math.max(1, Math.min(100, Number(data.get('thr')) || 20));
    await loadLottoArchive();
    L.sim = lottoSimulate({ draws: L.draws!, budget: L.simBudget, threshold: L.simThreshold * 1e6, seed: Date.now() % 100000 });
    ctx.render();
    return true;
  }
  if (kind === 'l-alert') {
    const auto = data.get('mode') !== 'custom';
    const amount = Math.round(Number(data.get('m')) * 1e6);
    if (!auto && !(amount >= 1e6 && amount <= 1e8)) { toast('סכום בין 1 ל-100 מיליון ₪'); return true; }
    await api.settings({ lottoAlert: auto ? null : amount }).then(() => toast('ההתראה נשמרה ✓')).catch((er) => toast(er.message));
    await ctx.loadMe(); ctx.render();
    return true;
  }
  return false;
}
