// D1 schema, created by the Worker itself (see ensureSchema in index.ts): the first scheduled run that can
// write runs every statement (all idempotent) and stores meta "schema" = SCHEMA_VERSION.
// Writes cost free-plan quota, so there is no migrations table and no secondary index a query doesn't use.

export const SCHEMA_VERSION = 2;

export const SCHEMA_SQL = `
-- Only draws newer than the static archive on GitHub Pages (normally less than a month; the monthly roll moves them out).
-- One row per draw, the 4 cards as columns. No secondary index: an insert costs exactly 1 row written.
CREATE TABLE IF NOT EXISTS draws (
  no INTEGER PRIMARY KEY,
  date TEXT NOT NULL,
  time TEXT,
  s INTEGER NOT NULL, h INTEGER NOT NULL, d INTEGER NOT NULL, c INTEGER NOT NULL,
  source TEXT NOT NULL,
  added_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- WITHOUT ROWID: a TEXT primary key would otherwise add a hidden index row to every write
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now'))) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY, -- no AUTOINCREMENT: it writes sqlite_sequence on every insert
  created_at TEXT NOT NULL,       -- ISO UTC
  month TEXT NOT NULL,            -- Israel month of purchase YYYY-MM
  game TEXT NOT NULL,
  picks TEXT NOT NULL,            -- JSON [[...],[...],[...],[...]]
  stake REAL NOT NULL,
  draws INTEGER NOT NULL,
  first_no INTEGER NOT NULL,
  cost REAL NOT NULL,
  ev REAL NOT NULL,               -- expected net return per ₪ when bought
  source TEXT NOT NULL,           -- manual | generator | push
  note TEXT
);
-- used by the ticket check after every draw (WHERE first_no <= ?)
CREATE INDEX IF NOT EXISTS tickets_range ON tickets(first_no);

CREATE TABLE IF NOT EXISTS ticket_results (
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  draw_no INTEGER NOT NULL,
  draw_date TEXT NOT NULL,
  month TEXT NOT NULL,
  hits INTEGER NOT NULL,
  gross REAL NOT NULL,
  net REAL NOT NULL,
  checked_at TEXT NOT NULL,
  PRIMARY KEY (ticket_id, draw_no)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS buy_tokens (
  token TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  ticket_id INTEGER
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS promos (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  factor REAL NOT NULL,
  url TEXT NOT NULL,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS push_log (
  id INTEGER PRIMARY KEY, -- no AUTOINCREMENT: it writes sqlite_sequence on every insert
  at TEXT NOT NULL DEFAULT (datetime('now')),
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  ok INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_fails (ip TEXT NOT NULL, at INTEGER NOT NULL);
-- used by the rate limit (WHERE ip = ? AND at > ?)
CREATE INDEX IF NOT EXISTS auth_fails_ip ON auth_fails(ip, at);
`;

/** Version 2 (v1.1.0, Lotto): one new table, one new column. Existing tickets, money and settings stay. */
export const SCHEMA_V2_SQL = `
-- Lotto draws newer than the static archive. One row per draw; the prize tables as JSON. No secondary index.
CREATE TABLE IF NOT EXISTS lotto_draws (
  no INTEGER PRIMARY KEY,
  date TEXT NOT NULL,
  time TEXT,
  nums TEXT NOT NULL,            -- "a.b.c.d.e.f"
  strong INTEGER NOT NULL,
  first INTEGER, second INTEGER, -- announced first/second prize (regular form)
  reg TEXT, dbl TEXT,            -- JSON [{w,a}] x 8 tiers
  paid INTEGER,
  source TEXT NOT NULL,
  added_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;
/** Added only when the column is missing (ALTER TABLE has no IF NOT EXISTS). */
export const ALTER_TICKETS_LOTTERY = "ALTER TABLE tickets ADD COLUMN lottery TEXT NOT NULL DEFAULT 'chance'";

const split = (sql: string) => sql
  .split('\n').map((l) => l.replace(/--.*$/, '')).join('\n')
  .split(';').map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
/** The statements one by one (comments stripped), for D1 batch(). */
export const SCHEMA_STATEMENTS: string[] = split(SCHEMA_SQL);
export const SCHEMA_V2_STATEMENTS: string[] = split(SCHEMA_V2_SQL);
