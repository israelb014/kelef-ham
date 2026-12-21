import './style.css';
import { RULES, CARDS, SUITS, GAME_IDS, N_CARDS, type GameId } from '../../src/shared/rules';
import { evTable, evForTicket, combos, ticketCost, validateTicket, ticketPrize, isSystem, PROFILES, type Picks, type Profile } from '../../src/shared/ev';
import { decodeArchive, type Archive } from '../../src/shared/archive';
import { aggregate, runTests, verdict, pText, KIND_HE, type TestResult } from '../../src/shared/stats';
import { History, STRATEGIES, cryptoRng, simulate, type StrategyId } from '../../src/shared/strategy';
import { budgetState } from '../../src/shared/money';
import { heSlot } from '../../src/shared/time';
import { api, getCode, setCode, type MeData, type PublicData, type FairnessData, type TicketRow } from './api';
import { L, initLotto, loadLottoPublic, loadLottoArchive, needsArchive, lHome, lEngine, lStats, lGen, lTickets, lSim, byGameCard, alertCard, isLottoTicket, lottoClick, lottoSubmit } from './lotto';
import { initShadow, scrShadow, shadowClick } from './shadow';
import { esc, money, pct, signed, odds, dmy, deal, miniPicks, miniDraw, ring, toast, tag, barChart, lineChart, wireCharts, ICONS, suitIcon, isRed } from './ui';

const VERSION = __APP_VERSION__;
const REPO = 'israelb014/kelef-ham';

// ---------------- state ----------------
const S: {
  pub: PublicData | null; me: MeData | null; arch: Archive | null; fair: FairnessData | null;
  meError: string; localProfile: Profile; statsWin: number;
  gen: { game: GameId; picks: Picks; stake: number; draws: number; strategy: StrategyId | 'manual' | 'bias' };
  sim: ReturnType<typeof simulate> | null; simBudget: number;
} = {
  pub: null, me: null, arch: null, fair: null, meError: '',
  localProfile: (localStorage.getItem('kh-profile') as Profile) || 'small', statsWin: 500,
  gen: { game: 'c3', picks: [[], [], [], []], stake: 5, draws: 1, strategy: 'manual' },
  sim: null, simBudget: 200,
};
const profile = (): Profile => S.me?.settings.profile ?? S.localProfile;

const ROUTES = ['home', 'engine', 'stats', 'gen', 'tickets', 'money', 'sim', 'shadow'] as const;
type Route = (typeof ROUTES)[number];
const NAV: Record<Route, { he: string; icon: string }> = {
  home: { he: 'בית', icon: ICONS.home }, engine: { he: 'מנוע', icon: ICONS.engine }, stats: { he: 'סטטיסטיקה', icon: ICONS.stats },
  gen: { he: 'מחולל', icon: ICONS.generator }, tickets: { he: 'הטפסים', icon: ICONS.tickets }, money: { he: 'כסף', icon: ICONS.money }, sim: { he: 'סימולטור', icon: ICONS.sim },
  shadow: { he: 'טופס צל', icon: ICONS.ghost },
};
type Game = 'chance' | 'lotto';
const GAME_KEY = 'kh-game';
let game: Game = localStorage.getItem(GAME_KEY) === 'lotto' ? 'lotto' : 'chance';
const route = (): Route => { const r = location.hash.replace(/^#\/?/, '') as Route; return ROUTES.includes(r) ? r : 'home'; };

// ---------------- data loading ----------------
async function loadPublic() { try { S.pub = await api.public(); } catch (e) { console.warn(e); } }
async function loadMe() {
  if (!getCode()) { S.me = null; return; }
  try { S.me = await api.me(); S.meError = ''; } catch (e) {
    S.me = null; S.meError = (e as Error).message;
    if ((e as { status?: number }).status === 401) { setCode(''); toast('הקוד האישי לא תקף – הזינו אותו שוב'); }
  }
}
let archP: Promise<void> | null = null;
function loadArchive() {
  archP ??= api.archive().then((a) => { S.arch = decodeArchive(a.files, a.recent); }).catch((e) => { archP = null; throw e; });
  return archP;
}
async function loadFair() { if (!S.fair) S.fair = await api.fairness().catch(() => null); }

// ---------------- shell ----------------
const app = document.getElementById('app')!;
function shell(body: string) {
  const r = route();
  app.innerHTML = `
  <div class="app">
    <header class="top">
      <div class="brand">${ICONS.logo}<span>קלף חם</span></div>
      <div class="game-seg" role="group" aria-label="משחק"><button data-act="game" data-v="chance" aria-pressed="${game === 'chance'}">צ'אנס</button><button data-act="game" data-v="lotto" aria-pressed="${game === 'lotto'}">לוטו</button></div>
      <button class="icon-btn ${getCode() ? 'on' : ''}" data-act="code" aria-label="${getCode() ? 'הקוד האישי מחובר' : 'הזנת קוד אישי'}">${ICONS.key}</button>
    </header>
    <div id="upd"></div>
    <main class="screen-enter">${body}</main>
  </div>
  <nav class="tabs" aria-label="מסכים"><div class="in">${ROUTES.map((k) => `<a href="#/${k}" ${k === r ? 'aria-current="page"' : ''}>${NAV[k].icon}<span>${NAV[k].he}</span></a>`).join('')}</div></nav>
  <dialog id="codeDlg"></dialog>`;
  wireCharts(app);
  updateBanner();
}

const loading = () => '<div class="skeleton"></div><div class="skeleton"></div>';
const needCode = (what: string) => `<div class="card"><h2>צריך קוד אישי</h2><p class="muted">${esc(what)} נשמרים בשרת ומוגנים בקוד בן 8 תווים. מזינים אותו פעם אחת, והוא נשמר במכשיר.</p><button class="btn primary" data-act="code">${ICONS.key} הזנת קוד</button></div>`;

// ---------------- screens ----------------
function scrHome(): string {
  const p = S.pub;
  if (!p) return loading();
  const last = p.draws[0];
  const me = S.me;
  const b = me?.budget;
  let rec = '';
  if (!getCode()) {
    const best = p.bestByProfile[profile()];
    rec = `<div class="card hot"><h2>ההמלצה של היום</h2><p class="muted">הטופס המשתלם ביותר בפרופיל "${PROFILES[profile()].he}" הוא <b style="color:var(--bone)">${esc(best?.gameHe)}</b> עם החזר צפוי של ${pct(best?.evPerShekel ?? 0)}. כדי לקבל טופס יומי עם קלפים, תקציב ו"קניתי" – הזינו את הקוד האישי.</p><button class="btn primary" data-act="code">${ICONS.key} הזנת קוד</button></div>`;
  } else if (!me) rec = S.meError ? `<div class="card"><p>${esc(S.meError)}</p></div>` : '<div class="skeleton"></div>';
  else if (!me.rec) rec = `<div class="card"><h2>ההמלצה של היום</h2><p class="muted">${esc(me.recReason ?? 'אין המלצה כרגע.')}</p></div>`;
  else {
    const r = me.rec;
    rec = `<div class="card hot">
      <div class="row between"><h2 style="margin:0">הטופס של היום</h2>${r.biased ? tag('מצב הטיה', 'warn', ICONS.alert) : tag('קלפים אקראיים', '', ICONS.shuffle)}</div>
      <div class="mid" style="margin:12px 0 6px">${esc(r.gameHe)} · ${money(r.stake)}</div>
      <div style="margin-bottom:12px">${miniPicks(r.picks)}</div>
      <div class="grid2 small"><div><div class="muted">החזר צפוי</div><b class="num" style="font-size:20px">${pct(r.evPerShekel)}</b></div><div><div class="muted">סיכוי לזכות במשהו</div><b class="num" style="font-size:20px">${odds(r.pAny)}</b></div></div>
      <p class="small muted" style="margin:12px 0">מכל ${money(r.stake)} חוזרים בממוצע ${money(r.evPerShekel * r.stake, 2)}. זה הטופס עם ההחזר הצפוי הגבוה בפרופיל שלך – לא הבטחה לזכייה.</p>
      <button class="btn primary block" data-act="buy-rec">${ICONS.check} קניתי את הטופס</button></div>`;
  }
  const next = p.next;
  return `
    <h1 class="screen">ההגרלה האחרונה</h1>
    ${last ? `<p class="lede">צ'אנס ${last.no} · ${dmy(last.date)}${last.time ? ` · ${last.time}` : ''}</p>${deal(last.cards)}` : ''}
    ${p.promos.length ? `<div class="banner"><div><b>מבצע פעיל בצ'אנס</b><div class="small">${esc(p.promos[0].text)}</div></div>${ICONS.flame}</div>` : ''}
    ${p.rules?.changed ? `<div class="banner"><div><b>חוקי הצ'אנס השתנו באתר</b><div class="small">החישובים עדיין לפי החוקים שנבדקו ב-${dmy(RULES.source.checkedAt)}.</div></div>${ICONS.alert}</div>` : ''}
    <div class="card" style="margin-top:18px"><div class="row between"><div><div class="muted small">ההגרלה הבאה${next ? ` · ${next.no}` : ''}</div><div class="countdown num" id="cd" data-at="${next?.at ?? 0}">--:--:--</div><div class="small muted">${next ? `סגירת מכירה ${heSlot(next)}` : ''}</div></div>
      ${b ? ring(1 - b.usedPct, money(b.remaining), 'נשאר החודש', 112) : ''}</div></div>
    ${rec}
    ${b && b.locked > 0 ? `<div class="card"><div class="row between"><div><h3>רווח נעול</h3><p class="small muted" style="margin:0">חצי מהרווח של החודש שמור בצד ולא חוזר לתקציב.</p></div><div class="mid num">${money(b.locked)}</div></div></div>` : ''}
    <p class="small muted">${p.total.toLocaleString('he-IL')} הגרלות בארכיון מאז ${p.firstDate ? dmy(p.firstDate) : ''}.</p>`;
}

function fairnessBlock(results: TestResult[], title: string): string {
  const v = verdict(results);
  const rows = (['gof', 'indep', 'runs'] as const).map((k) => {
    const rs = results.filter((r) => r.kind === k);
    return `<tr><td><b>${KIND_HE[k].name}</b><div class="small muted">${KIND_HE[k].q}</div></td>${rs.map((r) => `<td class="num" style="text-align:center;${r.pAdj < 0.001 ? 'color:var(--bad);font-weight:800' : r.pAdj < 0.05 ? 'color:var(--flame)' : ''}">${pText(r.p)}</td>`).join('')}</tr>`;
  }).join('');
  return `<div class="card"><div class="row between"><h3>${esc(title)}</h3>${tag(v.level === 'ok' ? 'אקראי' : v.level === 'watch' ? 'בגבול המקרי' : 'סטייה', v.level === 'ok' ? 'good' : 'warn', v.level === 'ok' ? ICONS.shield : ICONS.alert)}</div>
    <p style="margin:4px 0 10px">${esc(v.text)}</p>
    <div class="scroll-x"><table><thead><tr><th>מבחן</th>${SUITS.map((s, i) => `<th style="text-align:center"><span style="color:${isRed(i) ? 'var(--suit-red)' : 'var(--bone)'};display:inline-block;width:16px">${suitIcon(i)}</span></th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>
    <p class="small muted" style="margin:8px 0 0">המספרים הם p-value: הסיכוי לראות סטייה כזאת בהגרלה הוגנת. כי בודקים 12 מבחנים יחד (תיקון Bonferroni), סטייה נחשבת חריגה באמת רק מתחת ל-0.000083. מספר גדול = אין שום סימן להטיה.</p></div>`;
}

function scrEngine(): string {
  const table = evTable(RULES, S.pub?.promoFactor ?? 1);
  const pf = profile();
  const best = S.pub?.bestByProfile[pf];
  const regular = table.filter((r) => r.form === 'regular');
  const sys = table.filter((r) => r.form === 'system' && r.stake === 5);
  const gamesSorted = [...new Set(regular.map((r) => r.game))];
  const bestEv = regular[0]?.evPerShekel ?? 0;
  const cell = (g: GameId, st: number) => { const r = regular.find((x) => x.game === g && x.stake === st)!; return `<td class="num" style="text-align:center;${Math.abs(r.evPerShekel - bestEv) < 1e-9 ? 'color:var(--flame);font-weight:800' : ''}" title="${esc(r.gameHe)} ${st} ₪">${(r.evPerShekel * 100).toFixed(1)}${r.taxed ? '<sup style="color:var(--bad)">*</sup>' : ''}</td>`; };
  const matrix = `<div class="scroll-x"><table><thead><tr><th>משחק</th>${RULES.forms.regular.stakes.map((st) => `<th style="text-align:center">${st}</th>`).join('')}</tr></thead><tbody>${gamesSorted.map((g) => `<tr><td style="white-space:nowrap"><b>${esc(RULES.games[g].he)}</b></td>${RULES.forms.regular.stakes.map((st) => cell(g, st)).join('')}</tr>`).join('')}</tbody></table></div>`;
  const summary = gamesSorted.map((g) => regular.find((r) => r.game === g)!);
  const rowHtml = (r: typeof table[number], i: number) => `<tr class="${i === 0 ? 'best' : ''}"><td>${esc(r.gameHe)}</td><td class="num">${r.combos > 1 ? `${r.combos} × ` : ''}${r.stake} ₪</td><td class="num">${pct(r.evPerShekel)}</td><td class="num">${odds(r.pAny)}</td><td class="num">${odds(r.pTop)}</td><td class="num">${r.sdPerShekel.toFixed(1)}</td></tr>`;
  let fair = '';
  if (S.arch) {
    const n = S.arch.n;
    fair = fairnessBlock(runTests(aggregate(S.arch.cards)), `כל הארכיון (${n.toLocaleString('he-IL')} הגרלות)`) +
      fairnessBlock(runTests(aggregate(S.arch.cards, n - 5000, n)), '5,000 ההגרלות האחרונות') +
      fairnessBlock(runTests(aggregate(S.arch.cards, n - 500, n)), '500 ההגרלות האחרונות');
  } else fair = '<div class="skeleton"></div>';
  const bias = S.pub?.bias;
  return `
    <h1 class="screen">המנוע</h1>
    <p class="lede">מה באמת אפשר לשפר: סוג הטופס, ההשקעה והתזמון. בחירת הקלפים לא משנה את הסיכוי, אלא אם בדיקת ההוגנות מוצאת הטיה.</p>
    <div class="card hot"><h2>מה חשוב לך?</h2>
      <div class="seg" role="group" aria-label="פרופיל מטרה">${(Object.keys(PROFILES) as Profile[]).map((k) => `<button data-act="profile" data-v="${k}" aria-pressed="${k === pf}">${PROFILES[k].he}</button>`).join('')}</div>
      <p class="small muted" style="margin:10px 0 4px">${esc(PROFILES[pf].desc)}.</p>
      ${best ? `<div class="row between" style="margin-top:10px"><div><div class="muted small">הטופס של המנוע</div><div class="mid">${esc(best.gameHe)}</div></div><div style="text-align:left"><div class="muted small">החזר צפוי</div><div class="mid num">${pct(best.evPerShekel)}</div></div></div>` : ''}
    </div>
    <div class="card"><h2>החזר צפוי לכל ₪</h2>
      <p class="small muted">כמה אחוז מכל ₪ חוזר בממוצע, אחרי מס על זכיות גדולות (לפי מחשבון המס של מפעל הפיס). שום טופס לא מחזיר יותר ממה שהוא עולה.</p>
      <div class="scroll-x"><table><thead><tr><th>משחק (השקעה נמוכה)</th><th>החזר</th><th>זכייה כלשהי</th><th>פרס עליון</th><th>תנודתיות</th></tr></thead><tbody>${summary.map((r, i) => `<tr class="${i === 0 ? 'best' : ''}"><td>${esc(r.gameHe)}</td><td class="num">${pct(r.evPerShekel)}</td><td class="num">${odds(r.pAny)}</td><td class="num">${odds(r.pTop)}</td><td class="num">${r.sdPerShekel.toFixed(1)}</td></tr>`).join('')}</tbody></table></div>
      <h3 style="margin-top:16px">החזר באחוזים לפי השקעה (₪)</h3>${matrix}
      <p class="small muted"><span style="color:var(--bad)">*</span> הפרס העליון בהשקעה הזאת חייב במס, ולכן ההחזר יורד.</p>
      <details style="margin-top:12px"><summary class="muted">צ'אנס שיטתי</summary><p class="small muted">כל צירוף הוא משחק נפרד, ולכן ההחזר לכל ₪ זהה לטופס הרגיל. מה שמשתנה: יותר זכיות קטנות ופחות תנודתיות.</p><div class="scroll-x"><table><thead><tr><th>משחק</th><th>צירופים</th><th>החזר</th><th>זכייה כלשהי</th><th>פרס עליון</th><th>תנודתיות</th></tr></thead><tbody>${sys.map((r) => rowHtml(r, 1)).join('')}</tbody></table></div></details>
      <p class="small muted">"תנודתיות" = סטיית התקן של ההחזר לכל ₪. רב-הגרלתי לא משנה את ההחזר לכל ₪. מקור: <a href="${RULES.source.howToPlay}" target="_blank" rel="noopener">עמוד החוקים</a>, נבדק ${dmy(RULES.source.checkedAt)}.</p>
    </div>
    <div class="card"><h2>מצב הטיה</h2>
      ${bias?.active ? `<p>${tag('פעיל', 'warn', ICONS.alert)} נמצאה הטיה מובהקת שחזרה גם בחלון נפרד. ההמלצה מעדיפה: ${bias.biasedCards.map((c, s) => (c === null ? '' : `${SUITS[s].he} ${CARDS[c]}`)).filter(Boolean).join(', ')}.</p>`
        : `<p>${tag('כבוי', 'good', ICONS.shield)} הקלפים בהמלצה נבחרים באקראי לגמרי.</p>`}
      <p class="small muted">מצב הטיה נדלק רק אם אותה סדרה סוטה עם p&lt;0.001 (אחרי Bonferroni) גם ב-${(bias?.discoveryN ?? 0).toLocaleString('he-IL')} ההגרלות הישנות וגם ב-${(bias?.validationN ?? 0).toLocaleString('he-IL')} האחרונות, בנפרד.${bias?.checkedAt ? ` נבדק ${new Date(bias.checkedAt).toLocaleString('he-IL')}.` : ''}</p></div>
    <h2 style="margin-top:22px">בדיקת הוגנות</h2>
    ${fair}
    <div class="card"><h2>מבצעים</h2>${S.pub?.promos.length ? S.pub.promos.map((p) => `<div class="stack"><p>${esc(p.text)}</p><p class="small muted">נמצא ${new Date(p.first_seen).toLocaleDateString('he-IL')}${p.factor > 1 ? ` · פרסים ×${p.factor}` : ''} · <a href="${esc(p.url)}" target="_blank" rel="noopener">לעמוד</a></p></div>`).join('') : '<p class="muted">אין כרגע מבצע בצ\'אנס. האתר נסרק כל בוקר, ומבצע חדש יגיע בהתראה.</p>'}</div>`;
}

function scrStats(): string {
  const a = S.arch;
  if (!a) return `<h1 class="screen">סטטיסטיקה</h1>${loading()}`;
  const n = a.n, w = S.statsWin || n, from = n - w;
  const agg = aggregate(a.cards, from, n);
  const freq = SUITS.map((s, i) => `<div class="card"><div class="row between"><h3 style="display:flex;gap:6px;align-items:center"><span style="width:20px;color:${isRed(i) ? 'var(--suit-red)' : 'var(--bone)'}">${suitIcon(i)}</span>${s.he}</h3><span class="small muted">הקו המקווקו = הצפוי (${(w / 8).toFixed(w < 100 ? 1 : 0)})</span></div>${barChart(agg.suits[i].counts, w / 8, CARDS, { fmt: (v) => `${v} פעמים (${pct(v / w)})` })}</div>`).join('');
  // draws since each card appeared
  const since = SUITS.map((_, s) => CARDS.map((_, c) => { for (let i = n - 1; i >= 0; i--) if (a.cards[i * 4 + s] === c) return n - 1 - i; return n; }));
  const maxSince = Math.max(...since.flat());
  const heat = `<div class="heat"><span></span>${CARDS.map((c) => `<span class="h">${c}</span>`).join('')}${since.map((row, s) => `<span style="color:${isRed(s) ? 'var(--suit-red)' : 'var(--bone)'}">${suitIcon(s)}</span>${row.map((v) => `<span class="c" style="background:rgba(255,90,31,${(0.08 + 0.8 * (v / Math.max(1, maxSince))).toFixed(2)})">${v}</span>`).join('')}`).join('')}</div>`;
  // streaks: longest run of the same card in a suit inside the window, and the current one
  const streaks = SUITS.map((_, s) => {
    let best = 1, bestCard = a.cards[from * 4 + s], run = 1;
    for (let i = from + 1; i < n; i++) { if (a.cards[i * 4 + s] === a.cards[(i - 1) * 4 + s]) { run++; if (run > best) { best = run; bestCard = a.cards[i * 4 + s]; } } else run = 1; }
    let cur = 1; for (let i = n - 1; i > from && a.cards[i * 4 + s] === a.cards[(i - 1) * 4 + s]; i--) cur++;
    let longestGap = 0; const last = Array(N_CARDS).fill(from - 1);
    for (let i = from; i < n; i++) { const c = a.cards[i * 4 + s]; longestGap = Math.max(longestGap, i - last[c] - 1); last[c] = i; }
    return { best, bestCard, cur, curCard: a.cards[(n - 1) * 4 + s], longestGap };
  });
  // common full combinations
  const counts = new Map<number, number>();
  for (let i = from; i < n; i++) { const k = a.cards[i * 4] * 512 + a.cards[i * 4 + 1] * 64 + a.cards[i * 4 + 2] * 8 + a.cards[i * 4 + 3]; counts.set(k, (counts.get(k) ?? 0) + 1); }
  const top = [...counts.entries()].sort((x, y) => y[1] - x[1]).slice(0, 8);
  const decode = (k: number) => [k >> 9, (k >> 6) & 7, (k >> 3) & 7, k & 7];
  return `
    <h1 class="screen">סטטיסטיקה</h1>
    <p class="lede">מה יצא בעבר. מעניין לראות – אבל כל הגרלה חדשה מתחילה מאפס, וזה לא משנה את הסיכוי של אף קלף.</p>
    <div class="seg" role="group" aria-label="חלון זמן" style="margin-bottom:14px">${[[50, '50 אחרונות'], [500, '500 אחרונות'], [0, 'הכל']].map(([v, l]) => `<button data-act="win" data-v="${v}" aria-pressed="${S.statsWin === v}">${l}</button>`).join('')}</div>
    ${freq}
    <div class="card"><h2>הגרלות מאז שהקלף יצא</h2><p class="small muted">כמה הגרלות עברו מאז שכל קלף עלה בפעם האחרונה. כהה יותר = יותר זמן.</p>${heat}</div>
    <div class="card"><h2>רצפים</h2><table><thead><tr><th>סדרה</th><th>הרצף הארוך</th><th>עכשיו</th><th>הפער הארוך</th></tr></thead><tbody>${streaks.map((st, s) => `<tr><td>${SUITS[s].he}</td><td>${st.best} × ${CARDS[st.bestCard]}</td><td>${st.cur} × ${CARDS[st.curCard]}</td><td>${st.longestGap} הגרלות</td></tr>`).join('')}</tbody></table>
      <p class="small muted">רצף = אותו קלף כמה הגרלות ברציפות. פער = הכי הרבה הגרלות שקלף לא יצא.</p></div>
    <div class="card"><h2>צירופים נפוצים</h2><p class="small muted">בכל אחד מ-4,096 הצירופים מצפים ל-${(w / 4096).toFixed(w < 4096 ? 2 : 1)} הופעות בחלון הזה.</p><table><tbody>${top.map(([k, c]) => `<tr><td>${miniDraw(decode(k))}</td><td class="num">${c} פעמים</td></tr>`).join('')}</tbody></table></div>`;
}

function genPicksFromStrategy(st: StrategyId | 'bias') {
  const g = S.gen, k = RULES.games[g.game].suits;
  const rng = cryptoRng;
  let suits = [0, 1, 2, 3];
  const bias = S.pub?.bias;
  if (st === 'bias' && bias?.active) {
    const bs = bias.biasedCards.map((c, s) => (c !== null ? s : -1)).filter((s) => s >= 0);
    suits = [...bs, ...suits.filter((s) => !bs.includes(s))];
  } else for (let i = 3; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [suits[i], suits[j]] = [suits[j], suits[i]]; }
  suits = suits.slice(0, k);
  let pick: (s: number) => number = () => Math.floor(rng() * N_CARDS);
  if ((st === 'hot' || st === 'cold' || st === 'due') && S.arch) {
    const h = new History(S.arch.cards); h.advanceTo(S.arch.n);
    pick = (s) => h.pick(st, s, rng);
  }
  if (st === 'bias' && bias?.active) pick = (s) => bias.biasedCards[s] ?? Math.floor(rng() * N_CARDS);
  g.picks = [0, 1, 2, 3].map((s) => (suits.includes(s) ? [pick(s)] : []));
  g.strategy = st;
  if (isSystem(g.picks) || !RULES.forms.regular.stakes.includes(g.stake)) g.stake = 5;
}

function scrGen(): string {
  const g = S.gen;
  const sys = isSystem(g.picks);
  const stakes = sys ? RULES.forms.system.stakes : RULES.forms.regular.stakes;
  const problem = validateTicket(g);
  const ev = !problem ? evForTicket(g, RULES, S.pub?.promoFactor ?? 1) : null;
  const strategies: (StrategyId | 'bias')[] = ['random', 'hot', 'cold', 'due', ...(S.pub?.bias?.active ? ['bias' as const] : [])];
  return `
    <h1 class="screen">מחולל</h1>
    <p class="lede">בוחרים משחק וקלפים ידנית, או נותנים לאסטרטגיה לבחור. ההחזר הצפוי מוצג תמיד.</p>
    <div class="card"><h3>משחק</h3><div class="chips">${GAME_IDS.map((id) => `<button class="chip" data-act="g-game" data-v="${id}" aria-pressed="${g.game === id}">${RULES.games[id].he}</button>`).join('')}</div>
      <p class="small muted" style="margin:8px 0 0">בוחרים קלף ב-${RULES.games[g.game].suits} סדרות. עד 4 קלפים בסדרה = טופס שיטתי.</p></div>
    <div class="card"><div class="row between"><h3>קלפים</h3><button class="chip" data-act="g-clear">ניקוי</button></div>
      <div class="picker">${SUITS.map((s, si) => `<div class="suit ${isRed(si) ? 'red' : ''}"><span style="color:${isRed(si) ? 'var(--suit-red)' : 'var(--bone)'}">${suitIcon(si)}</span>${CARDS.map((c, ci) => `<button data-act="g-card" data-s="${si}" data-c="${ci}" aria-pressed="${g.picks[si].includes(ci)}" aria-label="${s.he} ${c}">${c}</button>`).join('')}</div>`).join('')}</div>
      <h3 style="margin-top:14px">בחירה לפי אסטרטגיה</h3>
      <div class="chips">${strategies.map((st) => `<button class="chip" data-act="g-strat" data-v="${st}" aria-pressed="${g.strategy === st}">${st === 'bias' ? 'לפי ההטיה' : STRATEGIES[st].he}</button>`).join('')}</div>
      <p class="small muted" style="margin:8px 0 0">${g.strategy === 'manual' ? 'בחירה ידנית.' : g.strategy === 'bias' ? 'הקלפים המוטים שנמצאו בבדיקת ההוגנות.' : `${esc(STRATEGIES[g.strategy as StrategyId].desc)}. לא משנה את הסיכוי.`}</p></div>
    <div class="card"><h3>השקעה ${sys ? 'לצירוף' : ''}</h3><div class="chips">${stakes.map((v) => `<button class="chip" data-act="g-stake" data-v="${v}" aria-pressed="${g.stake === v}">${v} ₪</button>`).join('')}</div>
      <h3 style="margin-top:12px">מספר הגרלות</h3><div class="chips">${RULES.forms.multiDraw.draws.map((v) => `<button class="chip" data-act="g-draws" data-v="${v}" aria-pressed="${g.draws === v}">${v}</button>`).join('')}</div></div>
    <div class="card hot">
      ${problem ? `<p class="muted">${esc(problem)}</p>` : `
      <div class="grid2"><div><div class="muted small">עלות</div><div class="mid num">${money(ticketCost(g))}</div><div class="small muted">${combos(g.picks)} צירופים × ${g.stake} ₪ × ${g.draws} הגרלות</div></div>
      <div><div class="muted small">החזר צפוי</div><div class="mid num">${pct(ev!.ev)}</div><div class="small muted">בממוצע ${money(ev!.ev * ticketCost(g), 2)} חוזרים</div></div></div>
      <p class="small muted">סיכוי לזכות במשהו בכל הגרלה: ${odds(ev!.pAny)}.</p>`}
      <button class="btn primary block" data-act="g-save" ${problem ? 'disabled' : ''}>${ICONS.check} שמור כטופס שקניתי</button>
      ${getCode() ? '' : '<p class="small muted">כדי לשמור טפסים צריך קוד אישי.</p>'}</div>`;
}

function ticketStatus(t: TicketRow): string {
  const me = S.me!;
  const res = me.results.filter((r) => r.ticket_id === t.id).sort((a, b) => a.draw_no - b.draw_no);
  const drawsByNo = new Map((S.pub?.draws ?? []).map((d) => [d.no, d.cards]));
  const items: string[] = [];
  for (let i = 0; i < t.draws; i++) {
    const no = t.first_no + i;
    const r = res.find((x) => x.draw_no === no);
    if (!r) items.push(`<div class="row between small"><span>הגרלה ${no}</span>${tag('ממתין')}</div>`);
    else {
      const cards = drawsByNo.get(no);
      items.push(`<div class="row between small"><span>הגרלה ${no} ${cards ? miniDraw(cards) : ''}</span>${r.net > 0 ? tag(`זכייה ${money(r.net)}`, 'good', ICONS.check) : tag(`${r.hits} פגיעות`, '')}</div>`);
    }
  }
  const won = res.reduce((s, r) => s + r.net, 0);
  return `<div class="card"><div class="row between"><div><b>${esc(RULES.games[t.game].he)}</b> <span class="muted small">#${t.id} · ${new Date(t.created_at).toLocaleDateString('he-IL')} · ${t.source === 'push' ? 'מההתראה' : t.source === 'generator' ? 'מהמחולל' : 'ידני'}</span></div><button class="icon-btn" style="width:38px;height:38px" data-act="t-del" data-v="${t.id}" aria-label="מחיקת טופס ${t.id}">${ICONS.trash}</button></div>
    <div style="margin:10px 0">${miniPicks(t.picks)}</div>
    <div class="small muted">${money(t.cost)} · ${combos(t.picks)} צירופים × ${t.stake} ₪ × ${t.draws} הגרלות · החזר צפוי ${pct(t.ev)}</div>
    <div class="stack" style="margin-top:10px">${items.join('')}</div>
    ${res.length ? `<div class="small" style="margin-top:8px">סה"כ זכיות: <b>${money(won)}</b></div>` : ''}</div>`;
}

function scrTickets(): string {
  if (!getCode()) return `<h1 class="screen">הטפסים שלי</h1>${needCode('הטפסים שלך')}`;
  if (!S.me) return `<h1 class="screen">הטפסים שלי</h1>${loading()}`;
  const t = S.me.tickets.filter((x) => !isLottoTicket(x));
  const lottoN = S.me.tickets.length - t.length;
  return `<h1 class="screen">הטפסים שלי</h1>
    <p class="lede">כל טופס נבדק אוטומטית אחרי כל הגרלה, וזכייה מגיעה בהתראה.${lottoN ? ` יש גם ${lottoN === 1 ? 'טופס לוטו אחד' : `${lottoN} טפסי לוטו`} – עוברים במתג למעלה.` : ''}</p>
    <a class="btn block" href="#/gen" style="text-decoration:none;color:inherit;margin-bottom:14px">${ICONS.plus} הוספת טופס</a>
    ${t.length ? t.map(ticketStatus).join('') : '<div class="card"><p class="muted">עוד אין טפסים. טופס נוסף מהמחולל, מההמלצה היומית או מכפתור "קניתי" בהתראת הבוקר.</p></div>'}`;
}

function scrMoney(): string {
  if (!getCode()) return `<h1 class="screen">כסף</h1>${needCode('התקציב וההוצאות')}`;
  if (!S.me) return `<h1 class="screen">כסף</h1>${loading()}`;
  const me = S.me, b = me.budget;
  const tot = me.months.reduce((s, m) => ({ spent: s.spent + m.spent, won: s.won + m.won, expected: s.expected + m.expected }), { spent: 0, won: 0, expected: 0 });
  const locked = me.months.reduce((s, m) => s + budgetState(m, me.settings.budget).locked, 0);
  return `<h1 class="screen">כסף</h1>
    <div class="card hot"><div class="row between">${ring(1 - b.usedPct, money(b.remaining), 'נשאר החודש')}
      <div style="text-align:left"><div class="muted small">נטו החודש</div><div class="mid num" style="color:${b.net >= 0 ? 'var(--good)' : 'var(--bone)'}">${signed(b.net)}</div><div class="small muted">הוצאה ${money(b.spent)} · זכיות ${money(b.won)}</div>${b.locked ? `<div class="small" style="color:var(--flame)">נעול ${money(b.locked)}</div>` : ''}</div></div>
      ${b.exhausted ? '<p class="note">התקציב של החודש נגמר. ההמלצה היומית נעצרת עד החודש הבא – האפליקציה עצמה ממשיכה לעבוד.</p>' : ''}</div>
    <div class="card"><h2>תקציב חודשי</h2><form class="row" data-form="budget"><input name="budget" type="number" min="0" max="100000" step="5" inputmode="numeric" value="${me.settings.budget}" aria-label="תקציב חודשי בשקלים" style="flex:1;background:var(--ink);border:1px solid var(--line);border-radius:14px;padding:12px;font-size:18px"><button class="btn primary">שמירה</button></form>
      <p class="small muted">זכיות חוזרות לתקציב, חוץ מ"רווח נעול": כשהחודש ברווח, חצי מהרווח נשמר בצד. התקציב משותף לצ'אנס וללוטו.</p></div>
    ${byGameCard(me)}
    ${game === 'lotto' ? alertCard(me) : ''}
    <div class="card"><h2>לפי חודש</h2>${me.months.length ? `<div class="scroll-x"><table><thead><tr><th>חודש</th><th>הוצאה</th><th>זכיות</th><th>נטו</th><th>החזר בפועל</th><th>צפוי</th></tr></thead><tbody>
      ${me.months.map((m) => `<tr><td>${m.month.split('-').reverse().join('/')}</td><td>${money(m.spent)}</td><td>${money(m.won)}</td><td>${signed(m.won - m.spent)}</td><td>${m.spent ? pct(m.won / m.spent) : '—'}</td><td>${m.spent ? pct(m.expected / m.spent) : '—'}</td></tr>`).join('')}
      <tr class="best"><td>סה"כ</td><td>${money(tot.spent)}</td><td>${money(tot.won)}</td><td>${signed(tot.won - tot.spent)}</td><td>${tot.spent ? pct(tot.won / tot.spent) : '—'}</td><td>${tot.spent ? pct(tot.expected / tot.spent) : '—'}</td></tr></tbody></table></div>
      <p class="small muted">"צפוי" = ההחזר התיאורטי של הטפסים שקנית. הפער מולו הוא מזל, לא שיטה.${locked ? ` רווח נעול מצטבר: ${money(locked)}.` : ''}</p>` : '<p class="muted">עוד אין הוצאות.</p>'}</div>`;
}

function scrSim(): string {
  const a = S.arch;
  if (!a) return `<h1 class="screen">סימולטור</h1>${loading()}`;
  const s = S.sim;
  let body = '';
  if (s) {
    const months = a.days.length;
    const labels = s.series[0].points.map((_, i) => { const d = a.days[Math.min(months - 1, Math.round((i / Math.max(1, s.series[0].points.length - 1)) * (months - 1)))]; return d ? d.slice(0, 4) : ''; });
    body = `<div class="card">${lineChart(s.series.map((x) => ({ name: x.he, points: x.points })), labels)}
      <table style="margin-top:12px"><thead><tr><th>אסטרטגיה</th><th>הוצאה</th><th>זכיות</th><th>החזר</th></tr></thead><tbody>${[...s.series].sort((x, y) => y.won / y.spent - x.won / x.spent).map((x) => `<tr><td>${esc(x.he)} <span class="small muted">(${RULES.games[x.game].he})</span></td><td>${money(Math.round(x.spent))}</td><td>${money(Math.round(x.won))}</td><td>${pct(x.won / x.spent)}</td></tr>`).join('')}</tbody></table>
      <p class="note">כל האסטרטגיות מפסידות לאורך זמן. ההבדלים ביניהן הם בעיקר מזל: זכייה גדולה אחת בצ'אנס 4 (פי 2,000) מזיזה את כל הקו. ההחזר הצפוי של הקלפים זהה בכל האסטרטגיות – רק סוג הטופס משנה אותו.</p></div>`;
  }
  return `<h1 class="screen">סימולטור</h1>
    <p class="lede">כל אסטרטגיה משחקת על כל הארכיון (${a.n.toLocaleString('he-IL')} הגרלות): טופס אחד של 5 ₪ בהגרלה הראשונה של כל יום, עם אותו תקציב חודשי.</p>
    <div class="card"><form class="row" data-form="sim"><label class="field" style="flex:1;margin:0"><span class="small muted">תקציב חודשי</span><input name="budget" type="number" min="5" step="5" value="${S.simBudget}"></label><button class="btn primary" style="align-self:end">${ICONS.sim} הרצה</button></form>
      <p class="small muted">חמים, קרים ומגיע לו משחקים צ'אנס 4. מנוע EV משחק את הטופס הטוב בפרופיל "${PROFILES[profile()].he}", עם קלפים אקראיים.</p></div>
    ${body}`;
}

const SCREENS: Record<Route, () => string> = { home: scrHome, engine: scrEngine, stats: scrStats, gen: scrGen, tickets: scrTickets, money: scrMoney, sim: scrSim, shadow: scrShadow };
const LOTTO_SCREENS: Record<Route, () => string> = { home: lHome, engine: lEngine, stats: lStats, gen: lGen, tickets: lTickets, money: scrMoney, sim: lSim, shadow: scrShadow };

function render() {
  const r = route();
  shell((game === 'lotto' ? LOTTO_SCREENS : SCREENS)[r]());
  document.title = `קלף חם · ${game === 'lotto' ? 'לוטו' : "צ'אנס"} · ${NAV[r].he}`;
  if (game === 'chance' && ['engine', 'stats', 'sim'].includes(r) && !S.arch) loadArchive().then(() => { if (route() === r && game === 'chance') render(); }).catch(() => toast('הארכיון לא נטען. בדקו חיבור.'));
  if (game === 'lotto' && needsArchive(r) && !L.draws) loadLottoArchive().then(() => { if (route() === r && game === 'lotto') render(); }).catch(() => toast('ארכיון הלוטו לא נטען. בדקו חיבור.'));
  if (game === 'lotto' && !L.pub && !L.pubError && !lottoPubP) lottoPubP = loadLottoPublic().then(() => { lottoPubP = null; if (game === 'lotto') render(); });
}
let lottoPubP: Promise<void> | null = null;
initShadow({ me: () => S.me, game: () => game, render: () => render(), loading });
initLotto({ me: () => S.me, meError: () => S.meError, render: () => render(), loadMe, codeDialog: () => codeDialog(), loading, needCode });

// ---------------- actions ----------------
function codeDialog() {
  const dlg = document.getElementById('codeDlg') as HTMLDialogElement;
  dlg.innerHTML = `<form method="dialog" data-form="code"><h2>קוד אישי</h2><p class="small muted">הקוד שמגן על הטפסים, הכסף וההגדרות. נשמר רק במכשיר הזה.</p>
    <div class="field"><input name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="8" minlength="8" dir="ltr" placeholder="XXXXXXXX" value="${esc(getCode())}" style="letter-spacing:.3em;text-align:center;font-weight:800"></div>
    <div class="row"><button class="btn primary" style="flex:1">שמירה</button>${getCode() ? '<button type="button" class="btn" data-act="logout">ניתוק</button>' : ''}<button type="button" class="btn" data-act="close">סגירה</button></div></form>`;
  dlg.showModal();
}

async function buy(spec: { game: GameId; picks: Picks; stake: number; draws: number }, source: string) {
  if (!getCode()) { codeDialog(); return; }
  try {
    const r = await api.addTicket({ ...spec, source });
    toast(`נשמר ✓ טופס #${r.ticket.id} להגרלה ${r.ticket.first_no}`);
    await loadMe(); render();
  } catch (e) { toast((e as Error).message); }
}

app.addEventListener('click', async (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
  if (!el) return;
  const act = el.dataset.act!, v = el.dataset.v ?? '';
  const g = S.gen;
  switch (act) {
    case 'code': codeDialog(); break;
    case 'game': game = v === 'lotto' ? 'lotto' : 'chance'; localStorage.setItem(GAME_KEY, game); render(); break;
    case 'close': (document.getElementById('codeDlg') as HTMLDialogElement).close(); break;
    case 'logout': setCode(''); S.me = null; (document.getElementById('codeDlg') as HTMLDialogElement).close(); render(); break;
    case 'profile':
      S.localProfile = v as Profile; localStorage.setItem('kh-profile', v);
      if (S.me) { await api.settings({ profile: v as Profile }).catch((er) => toast(er.message)); await loadMe(); }
      render(); break;
    case 'win': S.statsWin = Number(v); render(); break;
    case 'buy-rec': if (S.me?.rec) await buy(S.me.rec, 'generator'); break;
    case 'g-game': g.game = v as GameId; { const used = g.picks.map((a, s) => (a.length ? s : -1)).filter((s) => s >= 0); const k = RULES.games[g.game].suits; if (used.length > k) used.slice(k).forEach((s) => (g.picks[s] = [])); } g.strategy = 'manual'; render(); break;
    case 'g-card': {
      const s = Number(el.dataset.s), c = Number(el.dataset.c), a = g.picks[s];
      if (a.includes(c)) g.picks[s] = a.filter((x) => x !== c);
      else if (a.length >= RULES.forms.system.maxCardsPerSuit) { toast('עד 4 קלפים בסדרה'); break; }
      else {
        const used = g.picks.filter((x) => x.length).length;
        if (!a.length && used >= RULES.games[g.game].suits) { toast(`ב${RULES.games[g.game].he} משחקים ${RULES.games[g.game].suits} סדרות`); break; }
        g.picks[s] = [...a, c].sort((x, y) => x - y);
      }
      g.strategy = 'manual';
      if (isSystem(g.picks) && !RULES.forms.system.stakes.includes(g.stake)) g.stake = 5;
      render(); break;
    }
    case 'g-clear': g.picks = [[], [], [], []]; g.strategy = 'manual'; render(); break;
    case 'g-strat':
      if (['hot', 'cold', 'due'].includes(v) && !S.arch) { await loadArchive(); }
      genPicksFromStrategy(v as StrategyId | 'bias'); render(); break;
    case 'g-stake': g.stake = Number(v); render(); break;
    case 'g-draws': g.draws = Number(v); render(); break;
    case 'g-save': await buy({ game: g.game, picks: g.picks, stake: g.stake, draws: g.draws }, g.strategy === 'manual' ? 'manual' : 'generator'); break;
    case 't-del':
      if (confirm(`למחוק את טופס #${v}?`)) { await api.delTicket(Number(v)).catch((er) => toast(er.message)); await loadMe(); render(); }
      break;
    default: if (!shadowClick(act)) await lottoClick(act, v);
  }
});

app.addEventListener('submit', async (e) => {
  const f = e.target as HTMLFormElement;
  const kind = f.dataset.form;
  if (!kind) return;
  e.preventDefault();
  const data = new FormData(f);
  if (kind === 'code') {
    const code = String(data.get('code') ?? '').trim().toUpperCase();
    if (code.length !== 8) { toast('הקוד הוא 8 תווים'); return; }
    if (!(await api.auth(code))) { toast('הקוד לא נכון'); return; }
    setCode(code); (document.getElementById('codeDlg') as HTMLDialogElement).close();
    toast('מחובר ✓'); await loadMe(); render();
  } else if (kind === 'budget') {
    await api.settings({ budget: Number(data.get('budget')) }).then(() => toast('התקציב נשמר ✓')).catch((er) => toast(er.message));
    await loadMe(); render();
  } else if (await lottoSubmit(kind, data)) {
    // handled by the Lotto screens
  } else if (kind === 'sim') {
    S.simBudget = Math.max(5, Number(data.get('budget')) || 200);
    await loadArchive();
    const a = S.arch!;
    S.sim = simulate({ cards: a.cards, dayOfDraw: a.dayOfDraw, monthOfDay: a.monthOfDay, budget: S.simBudget, profile: profile(), seed: Date.now() % 100000 });
    render();
  }
});

// countdown
setInterval(() => {
  const el = document.getElementById('cd');
  if (!el) return;
  const ms = Number(el.dataset.at) - Date.now();
  if (ms <= 0) { el.textContent = 'ממתינים לתוצאה'; return; }
  const h = Math.floor(ms / 3600e3), m = Math.floor((ms % 3600e3) / 60e3), s = Math.floor((ms % 60e3) / 1e3);
  el.textContent = `${h > 23 ? `${Math.floor(h / 24)}d ` : ''}${String(h % 24).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}, 1000);

// ---------------- app updates (Android shell / .deb) ----------------
async function updateBanner() {
  const m = navigator.userAgent.match(/KelefHam(App|Desktop)\/(\d+\.\d+\.\d+)(?:\s*\((\w+)\))?/);
  const box = document.getElementById('upd');
  if (!m || !box) return;
  const [, kind, ver, mode] = m;
  if (kind === 'Desktop' && mode !== 'manual') return; // exe / AppImage update themselves (electron-updater)
  const latest = await latestVersion();
  if (!latest || !newer(latest, ver)) return;
  const file = kind === 'App' ? 'kelef-ham.apk' : 'kelef-ham.deb';
  box.innerHTML = `<div class="banner"><div><b>גרסה ${esc(latest)} זמינה</b><div class="small">יש לך ${esc(ver)}. מורידים ומתקינים מעל הקיימת.</div></div><a class="btn primary" href="https://github.com/${REPO}/releases/latest/download/${file}">${ICONS.download} הורדה</a></div>`;
}
let latestP: Promise<string | null> | null = null;
function latestVersion() {
  latestP ??= fetch(`https://api.github.com/repos/${REPO}/releases/latest`).then((r) => (r.ok ? r.json() : null)).then((j: { tag_name?: string } | null) => (j?.tag_name ? String(j.tag_name).replace(/^v/, '') : null)).catch(() => null);
  return latestP;
}
const newer = (a: string, b: string) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0); return false; };

// ---------------- boot ----------------
window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });
render();
Promise.all([loadPublic(), loadMe(), game === 'lotto' ? loadLottoPublic() : null]).then(render);
setInterval(() => {
  if (document.visibilityState !== 'visible') return;
  const snap = () => JSON.stringify([S.pub?.draws[0]?.no, S.pub?.promos.length, S.me?.results.length, S.me?.tickets.length, S.me?.budget, L.pub?.draws[0]?.no, L.pub?.next?.first]);
  const before = snap();
  Promise.all([loadPublic(), loadMe(), game === 'lotto' ? loadLottoPublic() : null]).then(() => {
    const after = snap();
    if (before !== after && !document.querySelector('dialog[open]') && !['gen', 'sim'].includes(route())) render();
  });
}, 120000);
console.info(`קלף חם ${VERSION}`);
// expose for tests
(window as unknown as { __kh: unknown }).__kh = { S, L, ticketPrize };
