import type { Manifest, YearFile } from '../../src/shared/archive';
import type { ParsedDraw } from '../../src/shared/parse';
import type { EvRow, Picks, Profile, TicketSpec } from '../../src/shared/ev';
import type { BudgetState, MonthMoney } from '../../src/shared/money';
import type { Recommendation } from '../../src/shared/strategy';
import type { GameId } from '../../src/shared/rules';
import type { TestResult } from '../../src/shared/stats';
import type { LottoDraw, LottoNext } from '../../src/shared/lotto-parse';
import type { LottoManifest, LottoYearFile } from '../../src/shared/lotto-archive';
import type { LottoBias, LottoEv, LottoForm, LottoModel, LottoTicket } from '../../src/shared/lotto';
import { EMPTY_SHADOW_MANIFEST, type Shadow, type ShadowManifest, type ShadowYearFile } from '../../src/shared/shadow';

export const API = (import.meta.env.VITE_API as string | undefined) ?? 'https://kelef-ham.israelb014.workers.dev';
export const ARCHIVE = 'https://israelb014.github.io/kelef-ham/archive/';
const CODE_KEY = 'kh-code';
export const getCode = () => localStorage.getItem(CODE_KEY) ?? '';
export const setCode = (c: string) => (c ? localStorage.setItem(CODE_KEY, c) : localStorage.removeItem(CODE_KEY));

export interface DrawLite { no: number; date: string; time: string | null; cards: number[] }
export interface PublicData {
  draws: DrawLite[]; total: number; firstDate: string | null;
  next: { no: number; date: string; hm: string; at: number } | null;
  promos: { id: string; text: string; factor: number; url: string; first_seen: string }[]; promoFactor: number;
  bias: { active: boolean; biasedCards: (number | null)[]; checkedAt: string; discoveryN: number; validationN: number } | null;
  rules: { changed: boolean; checkedAt: string; prizeDiff: string[] } | null;
  health: { streak: number; lastOk?: string; lastError?: string } | null;
  bestByProfile: Record<Profile, EvRow | null>;
}
export type Lottery = 'chance' | 'lotto';
export interface TicketRow { lottery?: Lottery; id: number; created_at: string; month: string; game: GameId; picks: Picks; stake: number; draws: number; first_no: number; cost: number; ev: number; source: string; note: string | null }
export interface ResultRow { ticket_id: number; draw_no: number; draw_date: string; hits: number; gross: number; net: number }
export interface MeData {
  settings: { budget: number; profile: Profile; lottoAlert?: number | null };
  months: MonthMoney[]; budget: BudgetState;
  rec: (Recommendation & { date: string }) | null; recReason?: string;
  tickets: TicketRow[]; results: ResultRow[]; lastNo: number;
  lottoRec?: LottoRec | null; lottoRecReason?: string;
  byGame?: { lottery: Lottery; spent: number; tickets: number; won: number }[];
}
/** Lotto ticket row: game 'lotto', picks = the Lotto ticket. Results: hits = best tier 1..8 (0 = nothing). */
export interface LottoTicketRow { lottery: 'lotto'; id: number; created_at: string; month: string; game: 'lotto'; picks: LottoTicket; stake: number; draws: number; first_no: number; cost: number; ev: number; source: string; note: string | null }
export interface LottoRec { date: string; drawNo: number; ticket: LottoTicket; he: string; cost: number; ev: number; evLo: number; evHi: number; pop: number[]; sharers: number; jackpot: number }
export interface LottoPublic {
  next: (LottoNext & { checkedAt: string }) | null;
  draws: LottoDraw[]; total: number; detailed: number; model: LottoModel; bias: LottoBias;
  evTable: { form: LottoForm; double: boolean; he: string; cost: number; ev: number; evLo: number; evHi: number; pFirst: number }[];
  tierP: number[]; ev: { regular: LottoEv; double: LottoEv };
}
export interface FairnessData { active: boolean; biasedCards: (number | null)[]; reasons: string[]; discovery: TestResult[]; validation: TestResult[]; full: TestResult[]; checkedAt: string; n: number; discoveryN: number; validationN: number }

async function call<T>(path: string, init: RequestInit = {}, auth = false): Promise<T> {
  const headers: Record<string, string> = { ...(init.headers as Record<string, string>) };
  if (auth) headers['x-kh-code'] = getCode();
  if (init.body) headers['content-type'] = 'application/json';
  const r = await fetch(API + path, { ...init, headers });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error((data as { error?: string }).error ?? `שגיאה ${r.status}`), { status: r.status });
  return data as T;
}

export const api = {
  public: () => call<PublicData>('/api/public'),
  /** Static archive from GitHub Pages + newer draws from D1. */
  archive: async () => {
    const base = (import.meta.env.VITE_ARCHIVE as string | undefined) ?? ARCHIVE;
    const m = (await (await fetch(`${base}manifest.json`, { cache: 'no-cache' })).json()) as Manifest;
    const [files, recent] = await Promise.all([
      Promise.all(m.years.map(async (y) => (await (await fetch(`${base}${y.file}?n=${y.n}`)).json()) as YearFile)),
      call<{ draws: ParsedDraw[] }>('/api/recent').then((r) => r.draws).catch(() => [] as ParsedDraw[]),
    ]);
    return { manifest: m, files, recent };
  },
  lottoPublic: () => call<LottoPublic>('/api/lotto/public'),
  /** Lotto archive (GitHub Pages) from a given year + newer draws from D1. */
  lottoArchive: async (fromYear = 0) => {
    const base = `${(import.meta.env.VITE_ARCHIVE as string | undefined) ?? ARCHIVE}lotto/`;
    const m = (await (await fetch(`${base}manifest.json`, { cache: 'no-cache' })).json()) as LottoManifest;
    const [files, recent] = await Promise.all([
      Promise.all(m.years.filter((y) => y.year >= fromYear).map(async (y) => (await (await fetch(`${base}${y.file}?n=${y.n}`)).json()) as LottoYearFile)),
      call<{ draws: LottoDraw[] }>('/api/lotto/recent').then((r) => r.draws).catch(() => [] as LottoDraw[]),
    ]);
    return { manifest: m, files, recent };
  },
  /** Shadow tickets still in D1 (newest first) + the archive window the Worker knows about. */
  shadowRecent: () => call<{ shadows: Shadow[]; archive: { until: string; rolledAt: number } }>('/api/shadow/recent'),
  /** Static shadow archive (GitHub Pages). No manifest yet (404) = empty archive. */
  shadowArchive: async () => {
    const base = `${(import.meta.env.VITE_ARCHIVE as string | undefined) ?? ARCHIVE}shadow/`;
    const r = await fetch(`${base}manifest.json`, { cache: 'no-cache' });
    if (r.status === 404) return { manifest: EMPTY_SHADOW_MANIFEST, files: [] as ShadowYearFile[] };
    if (!r.ok) throw new Error(`שגיאה ${r.status}`);
    const m = (await r.json()) as ShadowManifest;
    const files = await Promise.all(m.years.map(async (y) => (await (await fetch(`${base}${y.file}?n=${y.n}`)).json()) as ShadowYearFile));
    return { manifest: m, files };
  },
  addLottoTicket: (ticket: LottoTicket, source: 'manual' | 'generator', note?: string) => call<{ ticket: { id: number; first_no: number; cost: number; ev: number } }>('/api/tickets', { method: 'POST', body: JSON.stringify({ lottery: 'lotto', ticket, source, note }) }, true),
  fairness: () => call<FairnessData | null>('/api/fairness'),
  auth: (code: string) => fetch(API + '/api/auth', { method: 'POST', headers: { 'x-kh-code': code } }).then((r) => r.ok),
  me: () => call<MeData>('/api/me', {}, true),
  settings: (s: Partial<MeData['settings']>) => call('/api/settings', { method: 'POST', body: JSON.stringify(s) }, true),
  addTicket: (t: TicketSpec & { source: string; note?: string }) => call<{ ticket: { id: number; first_no: number } }>('/api/tickets', { method: 'POST', body: JSON.stringify(t) }, true),
  delTicket: (id: number) => call(`/api/tickets/${id}`, { method: 'DELETE' }, true),
};
