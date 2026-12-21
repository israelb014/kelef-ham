// "טופס צל" screen: what the engine's recommended ticket would have done, draw by draw, for the game in the switch.
// Data: the static archive (GitHub Pages) + shadows still in D1. Money here is virtual – it never touches the budget.
import { RULES } from '../../src/shared/rules';
import type { TicketSpec } from '../../src/shared/ev';
import { formHe, type LottoTicket } from '../../src/shared/lotto';
import { ilParts } from '../../src/shared/time';
import {
  totals, series, sinceFilter, playedTicket, inArchive, shadowTicketText, EMPTY_SHADOW_MANIFEST,
  type Shadow, type ShadowManifest, type Lottery, type RealTicket, type RealResult,
} from '../../src/shared/shadow';
import { api, getCode, type MeData } from './api';
import { esc, money, pct, signed, dmy, miniPicks, ring, tag, lineChart, ICONS } from './ui';

export interface ShadowCtx { me: () => MeData | null; game: () => Lottery; render: () => void; loading: () => string }
let ctx: ShadowCtx;
export const initShadow = (c: ShadowCtx) => { ctx = c; };

const PAGE = 50;
const SH: { all: Shadow[] | null; manifest: ShadowManifest; at: number; busy: boolean; error: string; archError: boolean; show: number } = {
  all: null, manifest: EMPTY_SHADOW_MANIFEST, at: 0, busy: false, error: '', archError: false, show: PAGE,
};

/** Archive shadows + D1 shadows the archive does not hold yet, deduped by id, newest first. */
export function mergeShadows(archived: Shadow[], recent: Shadow[], m: ShadowManifest): Shadow[] {
  const byId = new Map<string, Shadow>();
  for (const s of archived) byId.set(s.id, s);
  for (const s of recent) if (!inArchive(s, m)) byId.set(s.id, s);
  return [...byId.values()].sort((a, b) => b.drawDate.localeCompare(a.drawDate) || b.closesAt - a.closesAt || b.drawNo - a.drawNo);
}

async function load() {
  if (SH.busy) return;
  SH.busy = true;
  const [arch, recent] = await Promise.allSettled([api.shadowArchive(), api.shadowRecent()]);
  SH.busy = false; SH.at = Date.now();
  SH.archError = arch.status === 'rejected';
  const a = arch.status === 'fulfilled' ? arch.value : { manifest: EMPTY_SHADOW_MANIFEST, files: [] };
  if (recent.status === 'rejected' && arch.status === 'rejected') { SH.error = 'טופסי הצל לא נטענו. בדקו חיבור.'; }
  else {
    SH.error = '';
    SH.manifest = a.manifest;
    SH.all = mergeShadows(a.files.flatMap((f) => f.shadows), recent.status === 'fulfilled' ? recent.value.shadows : [], a.manifest);
  }
  if (/shadow/.test(location.hash)) ctx.render();
}

const sinceKey = (g: Lottery) => `kh-shadow-since-${g}`;
const getSince = (g: Lottery) => localStorage.getItem(sinceKey(g)) || null;

const GAME_HE: Record<Lottery, string> = { chance: "צ'אנס", lotto: 'לוטו' };
const ltr = (s: string) => `<span dir="ltr" style="unicode-bidi:isolate">${esc(s)}</span>`;

function ticketHtml(s: Shadow): string {
  if (s.lottery === 'chance') {
    const t = s.spec as TicketSpec;
    return `<div class="sh-t">${miniPicks(t.picks)}<span class="small muted">${esc(RULES.games[t.game]?.he ?? '')} · ${money(s.cost)}</span></div>
      <span class="sr-only">${esc(shadowTicketText(s))}</span>`;
  }
  return `<div class="sh-t"><b class="small">${esc(formHe(s.spec as LottoTicket))}</b><span class="small muted">${money(s.cost)}</span></div>
    <div class="sh-nums num">${shadowTicketText(s).split(' · ').map((tb) => `<div>${ltr(tb)}</div>`).join('')}</div>`;
}

function resultHtml(s: Shadow): string {
  if (s.checkedAt === null) return tag('ממתין להגרלה');
  if ((s.gross ?? 0) <= 0) return `<span class="tag bad">לא זכה ${ltr(`−${money(s.cost)}`)}</span>`;
  return tag(`זכה ${money(s.gross ?? 0)}`, 'good', ICONS.check);
}

function row(s: Shadow, real: RealTicket[]): string {
  const played = real.length ? playedTicket(s, real) : null;
  const gross = s.gross ?? 0, net = s.net ?? 0;
  const winLine = s.checkedAt !== null && gross > 0
    ? `<div class="small muted">${gross !== net ? `אחרי מס ${money(net)} · ` : ''}נטו ${ltr(signed(net - s.cost))}</div>` : '';
  return `<li class="sh-row">
    <div class="row between" style="align-items:flex-start"><div class="small"><b>הגרלה ${s.drawNo}</b><div class="muted">${dmy(s.drawDate)}${s.drawTime ? ` · ${ltr(s.drawTime)}` : ''}</div></div>${resultHtml(s)}</div>
    ${ticketHtml(s)}
    ${winLine || played ? `<div class="row between">${winLine || '<span></span>'}${played ? tag('שיחקתי בו', 'warn', ICONS.tickets) : ''}</div>` : ''}
  </li>`;
}

export function scrShadow(): string {
  const g = ctx.game();
  if (!SH.busy && (!SH.at || Date.now() - SH.at > 120000)) void load();
  const head = `<h1 class="screen">טופס צל</h1>
    <p class="lede">לכל הגרלת ${GAME_HE[g]} המנוע ממלא טופס וירטואלי לפי ההמלצה, נועל אותו לפני סגירת המכירה ובודק אותו אחרי ההגרלה. בלי כסף אמיתי.</p>`;
  if (!SH.all) return head + (SH.error ? `<div class="card"><p>${esc(SH.error)}</p><button class="btn" data-act="sh-reload">נסו שוב</button></div>` : ctx.loading());

  const since = getSince(g);
  const mine = SH.all.filter((s) => s.lottery === g);
  const list = sinceFilter(mine, since);
  const me = ctx.me();
  const real = { tickets: (me?.tickets ?? []) as unknown as RealTicket[], results: (me?.results ?? []) as RealResult[] };
  const honest = '<p class="note">טופס הצל מראה מה הייתה עושה ההמלצה של המנוע. הוא לא משנה את הסיכוי לזכות.</p>';
  const codeHint = getCode() ? '' : `<p class="small muted">עם קוד אישי יופיעו גם הטפסים שלך בגרף, וסימון "שיחקתי בו". <button class="linkbtn" data-act="code">הזנת קוד</button></p>`;
  const sinceBar = since
    ? `<div class="row between sh-since"><span class="small">סופר מ-${dmy(since)}</span><button class="chip" data-act="sh-all">הצג מההתחלה</button></div>`
    : `<button class="btn block" data-act="sh-since" style="margin-bottom:14px">תתחיל מהיום</button>`;

  if (!mine.length) {
    return `${head}<div class="card hot"><div class="row" style="gap:14px"><span class="sh-ghost">${ICONS.ghost}</span><div><h2 style="margin:0 0 4px">עוד אין טופסי צל</h2>
      <p class="muted" style="margin:0">טופס הצל הראשון נוצר אוטומטית לפני שהמכירה להגרלת ה${GAME_HE[g]} הבאה נסגרת. אחרי ההגרלה הוא נבדק, והתוצאה תופיע כאן.</p></div></div></div>${honest}`;
  }

  const t = totals(list);
  const ret = t.returnPct;
  const balance = `<div class="card hot">
    <div class="row between" style="align-items:flex-start"><h2 style="margin:0">יתרה וירטואלית</h2>${t.pending ? tag(`${t.pending} ממתינים להגרלה`) : ''}</div>
    <div class="row between" style="margin-top:12px">
      ${ring(ret ?? 0, ret === null ? '—' : pct(ret, 0), 'החזר בפועל', 112)}
      <div class="sh-kpi">
        <div><span class="muted small">הושקע</span><b class="num">${ltr(money(t.spent))}</b></div>
        <div><span class="muted small">זכה</span><b class="num">${ltr(money(t.won))}</b></div>
        <div><span class="muted small">נטו</span><b class="num" style="color:${t.net > 0 ? 'var(--good)' : 'var(--bone)'}">${ltr(signed(t.net))}</b></div>
      </div>
    </div>
    <p class="small muted" style="margin:12px 0 0">${!t.checked ? `עוד אין טופס צל שנבדק${since ? ` מאז ${dmy(since)}` : ''}. המספרים יתעדכנו אחרי ההגרלה הבאה.` : `${t.checked.toLocaleString('he-IL')} טפסים נבדקו${since ? ` מאז ${dmy(since)}` : ' מהיום הראשון'}. לפי ההחזר הצפוי היה אמור לצאת ${ltr(signed(t.expected))}. זכייה נספרת אחרי מס, וטופס שממתין להגרלה עוד לא נספר.`}</p>
  </div>`;

  const pts = series(list, g, real, since);
  let chart = '';
  if (pts.length) {
    const withReal = !!me;
    const p0 = [{ date: '', shadow: 0, ev: 0, real: 0 }, ...pts];
    const xl = p0.map((p, i) => (i ? dmy(p.date).slice(0, 5) : 'התחלה'));
    const sers = [
      { name: 'טופס צל', points: p0.map((p) => p.shadow) },
      { name: 'החזר צפוי', points: p0.map((p) => p.ev), dash: '5 4' },
      ...(withReal ? [{ name: 'הטפסים שלי', points: p0.map((p) => p.real) }] : []),
    ];
    const span = Math.max(...sers.flatMap((s) => s.points.map(Math.abs)));
    const yFmt = (v: number) => (span >= 10000 ? `${Math.round(v / 1000)}k` : `${Math.round(v).toLocaleString('he-IL')}`);
    chart = `<div class="card"><h2>נטו מצטבר</h2><p class="small muted" style="margin-top:-4px">₪, לפי יום הגרלה. נגיעה בגרף מראה את היום.</p>
      ${lineChart(sers, xl, { yFmt, aria: 'נטו מצטבר של טופס הצל מול הצפוי והטפסים שלי', endLabels: ['צל', 'צפוי', ...(withReal ? ['שלי'] : [])] })}
      ${codeHint}</div>`;
  }

  const shown = list.slice(0, SH.show);
  const rows = list.length
    ? `<ul class="sh-list">${shown.map((s) => row(s, real.tickets)).join('')}</ul>${list.length > shown.length ? `<button class="btn block" data-act="sh-more" style="margin-top:12px">עוד (${(list.length - shown.length).toLocaleString('he-IL')} נוספים)</button>` : ''}`
    : `<p class="muted">מאז ${dmy(since!)} עוד אין טופסי צל. הבא ייווצר לפני סגירת המכירה.</p>`;

  return `${head}${sinceBar}${balance}${honest}${chart}
    <div class="card"><div class="row between"><h2 style="margin:0">כל טופסי הצל</h2><span class="small muted">${list.length.toLocaleString('he-IL')}</span></div>${rows}</div>
    ${SH.archError ? '<p class="small muted">הארכיון הסטטי לא נטען – מוצגים רק הטפסים מהחודש האחרון.</p>' : ''}`;
}

/** Click actions of this screen. Returns true when handled. */
export function shadowClick(act: string): boolean {
  const g = ctx?.game();
  switch (act) {
    case 'sh-since': localStorage.setItem(sinceKey(g), ilParts().date); SH.show = PAGE; break;
    case 'sh-all': localStorage.removeItem(sinceKey(g)); SH.show = PAGE; break;
    case 'sh-more': SH.show += PAGE; break;
    case 'sh-reload': SH.at = 0; SH.error = ''; break;
    default: return false;
  }
  ctx.render();
  return true;
}
