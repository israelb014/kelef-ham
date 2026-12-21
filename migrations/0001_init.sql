-- Draws in chronological order. seq = position in the archive (draw numbers restarted every year until 1998).
CREATE TABLE draws (
  seq INTEGER PRIMARY KEY,
  no INTEGER NOT NULL,
  date TEXT NOT NULL,
  time TEXT,
  s INTEGER NOT NULL, h INTEGER NOT NULL, d INTEGER NOT NULL, c INTEGER NOT NULL,
  source TEXT NOT NULL,
  added_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (date, no)
);
CREATE INDEX draws_no ON draws(no);

-- Compact archive for the apps: 4 chars per draw ('0'..'7' = 7..A, order ♠♥♦♣), one row per year.
CREATE TABLE archive_chunks (
  year INTEGER PRIMARY KEY,
  first_seq INTEGER NOT NULL,
  cards TEXT NOT NULL,
  days TEXT NOT NULL -- "YYYY-MM-DD:count;..." in order
);

CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')));

CREATE TABLE tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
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
CREATE INDEX tickets_range ON tickets(first_no);

CREATE TABLE ticket_results (
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  draw_no INTEGER NOT NULL,
  draw_date TEXT NOT NULL,
  month TEXT NOT NULL,
  hits INTEGER NOT NULL,
  gross REAL NOT NULL,
  net REAL NOT NULL,
  checked_at TEXT NOT NULL,
  PRIMARY KEY (ticket_id, draw_no)
);

CREATE TABLE buy_tokens (
  token TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  ticket_id INTEGER
);

CREATE TABLE promos (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  factor REAL NOT NULL,
  url TEXT NOT NULL,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE push_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  ok INTEGER NOT NULL
);

CREATE TABLE auth_fails (ip TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX auth_fails_ip ON auth_fails(ip, at);
