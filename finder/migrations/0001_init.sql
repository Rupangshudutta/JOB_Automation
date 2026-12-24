-- Job Finder index on Cloudflare D1 (SQLite).
-- Facts about each job are stored once. Nothing here depends on who is searching:
-- fit is computed per search, in the Worker, from the visitor's profile.
-- Every statement is idempotent (IF NOT EXISTS): the Worker also applies this schema itself on first use
-- (src/worker/schema.ts), so a Git-connected deploy works without a migration step.

CREATE TABLE IF NOT EXISTS jobs (
  id                 TEXT PRIMARY KEY,          -- first 32 hex chars of sha256(canonical url)
  source             TEXT NOT NULL,             -- greenhouse, lever, ashby, himalayas, remoteok, adzuna
  url                TEXT NOT NULL,
  apply_url          TEXT NOT NULL,
  title              TEXT NOT NULL,
  company            TEXT NOT NULL,
  location           TEXT,
  work_mode          TEXT NOT NULL CHECK (work_mode IN ('remote', 'hybrid', 'office', 'unknown')),
  work_mode_inferred INTEGER NOT NULL DEFAULT 0,
  countries          TEXT NOT NULL DEFAULT '',  -- ",IN,US," so one country can be matched with LIKE
  remote_scope       TEXT NOT NULL CHECK (remote_scope IN ('worldwide', 'countries', 'unknown', 'not_remote')),
  in_india           INTEGER NOT NULL,          -- located in India, or remote and open to India
  international      INTEGER NOT NULL,          -- located abroad, or remote and open beyond India
  skills             TEXT NOT NULL DEFAULT '',  -- space-separated skill slugs from the dictionary
  experience_min     INTEGER,
  posted_at          INTEGER,                   -- epoch ms, as the source states it
  description        TEXT NOT NULL DEFAULT '',  -- plain text, at most 6000 chars (Adzuna: excerpt only)
  credit_label       TEXT NOT NULL,
  credit_url         TEXT NOT NULL,
  content_hash       TEXT NOT NULL,
  unit               TEXT NOT NULL,             -- the ingest unit that last saw it
  first_seen_at      INTEGER NOT NULL,
  last_seen_at       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS jobs_scope_idx ON jobs (work_mode, in_india, international, posted_at DESC);
CREATE INDEX IF NOT EXISTS jobs_unit_seen_idx ON jobs (unit, last_seen_at);

-- Full-text index on what matters for relevance: title, company and skill slugs.
-- Kept in step by the triggers below (external-content FTS5 table).
CREATE VIRTUAL TABLE IF NOT EXISTS jobs_fts USING fts5(
  title, company, skills,
  content = 'jobs', content_rowid = 'rowid',
  tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TRIGGER IF NOT EXISTS jobs_ai AFTER INSERT ON jobs BEGIN
  INSERT INTO jobs_fts (rowid, title, company, skills) VALUES (new.rowid, new.title, new.company, new.skills);
END;
CREATE TRIGGER IF NOT EXISTS jobs_ad AFTER DELETE ON jobs BEGIN
  INSERT INTO jobs_fts (jobs_fts, rowid, title, company, skills) VALUES ('delete', old.rowid, old.title, old.company, old.skills);
END;
CREATE TRIGGER IF NOT EXISTS jobs_au AFTER UPDATE OF title, company, skills ON jobs BEGIN
  INSERT INTO jobs_fts (jobs_fts, rowid, title, company, skills) VALUES ('delete', old.rowid, old.title, old.company, old.skills);
  INSERT INTO jobs_fts (rowid, title, company, skills) VALUES (new.rowid, new.title, new.company, new.skills);
END;

-- One row per ingest unit (a feed, a search, one company board).
CREATE TABLE IF NOT EXISTS source_state (
  unit         TEXT PRIMARY KEY,
  status       TEXT NOT NULL DEFAULT 'never'
               CHECK (status IN ('ok', 'empty', 'blocked', 'error', 'gone', 'skipped', 'never')),
  last_run_at  INTEGER,
  next_run_at  INTEGER NOT NULL DEFAULT 0,
  last_error   TEXT,
  last_count   INTEGER
);

-- D1 rows written per UTC day, so ingest stops before the Free plan's daily write limit.
CREATE TABLE IF NOT EXISTS usage_daily (
  day          TEXT PRIMARY KEY,                -- YYYY-MM-DD (UTC)
  rows_written INTEGER NOT NULL DEFAULT 0
);
