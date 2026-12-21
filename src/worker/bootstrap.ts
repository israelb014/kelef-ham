// The Worker creates its own D1 schema: no manual migration step, nothing that depends on a person or a session.
// The first scheduled run that can write runs the whole schema in one atomic batch, together with the
// meta flags "schema" (done) and "migration" (pending until the missing draws are filled in).
import type { Db } from './db';
import { SCHEMA_STATEMENTS, SCHEMA_VERSION } from './schema';

export type SchemaState = { state: 'ready' } | { state: 'created' } | { state: 'missing' } | { state: 'failed'; error: string };

/** While the D1 daily write quota may still be exhausted (it resets 00:00 UTC), a failed schema write stays silent. */
export const QUIET_UNTIL = Date.UTC(2026, 11, 22, 2, 0, 0); // 2026-12-22 02:00 UTC

const NO_TABLE = /no such table/i;

export async function ensureSchema(db: Db, create: boolean): Promise<SchemaState> {
  try {
    const row = await db.prepare("SELECT v FROM meta WHERE k = 'schema'").first<{ v: string }>();
    if (row && Number(row.v) >= SCHEMA_VERSION) return { state: 'ready' };
  } catch (e) {
    if (!NO_TABLE.test(String(e))) return { state: 'failed', error: String(e) };
  }
  if (!create) return { state: 'missing' };
  try {
    await db.batch([
      ...SCHEMA_STATEMENTS.map((s) => db.prepare(s)),
      db.prepare("INSERT OR IGNORE INTO meta (k, v) VALUES ('migration', ?)").bind(JSON.stringify({ state: 'pending', since: new Date().toISOString() })),
      db.prepare("INSERT INTO meta (k, v) VALUES ('schema', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(String(SCHEMA_VERSION)),
    ]);
    return { state: 'created' };
  } catch (e) {
    return { state: 'failed', error: String(e) };
  }
}
