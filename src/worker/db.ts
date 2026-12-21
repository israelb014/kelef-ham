// D1 wrapper that counts rows written (from each result's meta.rows_written) and keeps a daily counter,
// so the Worker stays far from the free-plan limit of 100,000 rows written per day (resets 00:00 UTC).

export const SOFT_LIMIT = 50_000;
export const COUNTER_KEY = 'writes';

interface Counter { date: string; n: number; alerted?: boolean }

export class Stmt {
  constructor(private db: Db, private s: D1PreparedStatement) {}
  bind(...values: unknown[]) { return new Stmt(this.db, this.s.bind(...values)); }
  get raw() { return this.s; }
  async run() { const r = await this.s.run(); this.db.count(r.meta); return r; }
  async all<T = Record<string, unknown>>() { const r = await this.s.all<T>(); this.db.count(r.meta); return r; }
  async first<T = Record<string, unknown>>(): Promise<T | null> { const r = await this.all<T>(); return r.results[0] ?? null; }
}

export class Db {
  written = 0;          // rows written by this invocation
  before = 0;           // rows written today before this invocation
  private today = '';
  private alerted = false;
  private loaded = false;
  constructor(public raw: D1Database, private now = () => new Date()) {}

  count(meta: { rows_written?: number } | undefined) { this.written += meta?.rows_written ?? 0; }
  prepare(sql: string) { return new Stmt(this, this.raw.prepare(sql)); }
  async batch(stmts: Stmt[]) { const rs = await this.raw.batch(stmts.map((s) => s.raw)); for (const r of rs) this.count(r.meta); return rs; }

  utcDate() { return this.now().toISOString().slice(0, 10); }
  async load() {
    if (this.loaded) return;
    this.today = this.utcDate();
    const row = await this.raw.prepare('SELECT v FROM meta WHERE k = ?').bind(COUNTER_KEY).first<{ v: string }>();
    const c = row ? (JSON.parse(row.v) as Counter) : null;
    if (c && c.date === this.today) { this.before = c.n; this.alerted = !!c.alerted; }
    this.loaded = true;
  }
  get total() { return this.before + this.written; }
  /** Non-essential writes (logs, health, caches, promos, rate-limit records) stop above the soft limit. */
  get nonEssentialAllowed() { return this.total < SOFT_LIMIT; }
  /** True once per UTC day, the first time the soft limit is crossed. */
  shouldAlert() { if (!this.alerted && this.total >= SOFT_LIMIT) { this.alerted = true; return true; } return false; }

  /** Adds this invocation's writes (+1 for the counter row itself) atomically; only if something was written. */
  async flush() {
    if (!this.loaded || this.written === 0) return;
    const add = this.written + 1;
    await this.raw.prepare(
      `INSERT INTO meta (k, v, updated_at) VALUES (?1, json_object('date', ?2, 'n', ?3, 'alerted', ?4), datetime('now'))
       ON CONFLICT(k) DO UPDATE SET updated_at = datetime('now'), v = CASE WHEN json_extract(meta.v, '$.date') = ?2
         THEN json_set(meta.v, '$.n', json_extract(meta.v, '$.n') + ?3, '$.alerted', MAX(COALESCE(json_extract(meta.v, '$.alerted'), 0), ?4))
         ELSE excluded.v END`,
    ).bind(COUNTER_KEY, this.today, add, this.alerted ? 1 : 0).run();
    this.before += add; this.written = 0;
  }
}
