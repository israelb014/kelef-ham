// Helpers shared by the Chance and Lotto parts of the Worker.
import type { Db } from './db';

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

export const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
export const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type, x-kh-code', 'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS', 'access-control-max-age': '86400' };
export const json = (data: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS, ...extra } });
export const err = (message: string, status = 400) => json({ error: message }, status);

export async function fetchText(url: string, timeoutMs = 20000): Promise<string> {
  const r = await fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'he-IL,he;q=0.9' }, signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw new Error(`${url} → HTTP ${r.status}`);
  const t = await r.text();
  if (!t) throw new Error(`${url} → empty body`);
  return t;
}

export async function getMeta<T>(env: AppEnv, k: string, fallback: T): Promise<T> {
  const row = await env.DB.prepare('SELECT v FROM meta WHERE k = ?').bind(k).first<{ v: string }>();
  return row ? (JSON.parse(row.v) as T) : fallback;
}
export async function setMeta(env: AppEnv, k: string, v: unknown) {
  await env.DB.prepare("INSERT INTO meta (k, v, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at").bind(k, JSON.stringify(v)).run();
}

export function randomToken(bytes = 24): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ---------------- push ----------------
export interface PushOpts { title: string; message: string; priority?: 1 | 2 | 3 | 4 | 5; tags?: string[]; actions?: unknown[]; click?: string }
export async function push(env: AppEnv, kind: string, o: PushOpts): Promise<boolean> {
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

export const fmtMoney = (x: number) => `${x.toLocaleString('he-IL', { maximumFractionDigits: 2 })} ₪`;
