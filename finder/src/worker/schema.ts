/**
 * The D1 schema, applied by the Worker itself the first time it touches the database.
 *
 * Why: a deploy from GitHub runs `wrangler deploy` only, and Wrangler creates
 * the D1 database automatically when wrangler.jsonc has no database_id. Nothing runs the
 * migration then, so the Worker makes sure the tables exist before its first query.
 *
 * The SQL here must stay identical to the files in migrations/ (a test checks this). Every
 * statement uses IF NOT EXISTS, so running it again, or running `wrangler d1 migrations apply`
 * after the Worker already created the tables, changes nothing.
 */

export const SCHEMA_SQL = "-- Job Finder index on Cloudflare D1 (SQLite).\n-- Facts about each job are stored once. Nothing here depends on who is searching:\n-- fit is computed per search, in the Worker, from the visitor's profile.\n-- Every statement is idempotent (IF NOT EXISTS): the Worker also applies this schema itself on first use\n-- (src/worker/schema.ts), so a Git-connected deploy works without a migration step.\n\nCREATE TABLE IF NOT EXISTS jobs (\n  id                 TEXT PRIMARY KEY,          -- first 32 hex chars of sha256(canonical url)\n  source             TEXT NOT NULL,             -- greenhouse, lever, ashby, himalayas, remoteok, adzuna\n  url                TEXT NOT NULL,\n  apply_url          TEXT NOT NULL,\n  title              TEXT NOT NULL,\n  company            TEXT NOT NULL,\n  location           TEXT,\n  work_mode          TEXT NOT NULL CHECK (work_mode IN ('remote', 'hybrid', 'office', 'unknown')),\n  work_mode_inferred INTEGER NOT NULL DEFAULT 0,\n  countries          TEXT NOT NULL DEFAULT '',  -- \",IN,US,\" so one country can be matched with LIKE\n  remote_scope       TEXT NOT NULL CHECK (remote_scope IN ('worldwide', 'countries', 'unknown', 'not_remote')),\n  in_india           INTEGER NOT NULL,          -- located in India, or remote and open to India\n  international      INTEGER NOT NULL,          -- located abroad, or remote and open beyond India\n  skills             TEXT NOT NULL DEFAULT '',  -- space-separated skill slugs from the dictionary\n  experience_min     INTEGER,\n  posted_at          INTEGER,                   -- epoch ms, as the source states it\n  description        TEXT NOT NULL DEFAULT '',  -- plain text, at most 6000 chars (Adzuna: excerpt only)\n  credit_label       TEXT NOT NULL,\n  credit_url         TEXT NOT NULL,\n  content_hash       TEXT NOT NULL,\n  unit               TEXT NOT NULL,             -- the ingest unit that last saw it\n  first_seen_at      INTEGER NOT NULL,\n  last_seen_at       INTEGER NOT NULL\n);\nCREATE INDEX IF NOT EXISTS jobs_scope_idx ON jobs (work_mode, in_india, international, posted_at DESC);\nCREATE INDEX IF NOT EXISTS jobs_unit_seen_idx ON jobs (unit, last_seen_at);\n\n-- Full-text index on what matters for relevance: title, company and skill slugs.\n-- Kept in step by the triggers below (external-content FTS5 table).\nCREATE VIRTUAL TABLE IF NOT EXISTS jobs_fts USING fts5(\n  title, company, skills,\n  content = 'jobs', content_rowid = 'rowid',\n  tokenize = 'unicode61 remove_diacritics 2'\n);\nCREATE TRIGGER IF NOT EXISTS jobs_ai AFTER INSERT ON jobs BEGIN\n  INSERT INTO jobs_fts (rowid, title, company, skills) VALUES (new.rowid, new.title, new.company, new.skills);\nEND;\nCREATE TRIGGER IF NOT EXISTS jobs_ad AFTER DELETE ON jobs BEGIN\n  INSERT INTO jobs_fts (jobs_fts, rowid, title, company, skills) VALUES ('delete', old.rowid, old.title, old.company, old.skills);\nEND;\nCREATE TRIGGER IF NOT EXISTS jobs_au AFTER UPDATE OF title, company, skills ON jobs BEGIN\n  INSERT INTO jobs_fts (jobs_fts, rowid, title, company, skills) VALUES ('delete', old.rowid, old.title, old.company, old.skills);\n  INSERT INTO jobs_fts (rowid, title, company, skills) VALUES (new.rowid, new.title, new.company, new.skills);\nEND;\n\n-- One row per ingest unit (a feed, a search, one company board).\nCREATE TABLE IF NOT EXISTS source_state (\n  unit         TEXT PRIMARY KEY,\n  status       TEXT NOT NULL DEFAULT 'never'\n               CHECK (status IN ('ok', 'empty', 'blocked', 'error', 'gone', 'skipped', 'never')),\n  last_run_at  INTEGER,\n  next_run_at  INTEGER NOT NULL DEFAULT 0,\n  last_error   TEXT,\n  last_count   INTEGER\n);\n\n-- D1 rows written per UTC day, so ingest stops before the Free plan's daily write limit.\nCREATE TABLE IF NOT EXISTS usage_daily (\n  day          TEXT PRIMARY KEY,                -- YYYY-MM-DD (UTC)\n  rows_written INTEGER NOT NULL DEFAULT 0\n);\n";

export const ACCOUNTS_SQL = "-- Accounts for Nana. Find jobs needs none of this and never reads it.\n-- Rule: every table with a person's data has a user_id, and is listed in PERSONAL_TABLES (src/worker/nana/person.ts),\n-- so that \"Download my data\" and \"Delete my account\" always cover it. A test checks both.\n-- Every statement is idempotent, like 0001.\n\nCREATE TABLE IF NOT EXISTS users (\n  id           TEXT PRIMARY KEY,                -- 32 random hex characters\n  google_sub   TEXT NOT NULL UNIQUE,            -- Google's own id for the account; an email address can change\n  email        TEXT NOT NULL,\n  name         TEXT NOT NULL,\n  created_at   INTEGER NOT NULL,                -- epoch ms, as everywhere\n  last_seen_at INTEGER NOT NULL\n);\n\n-- One row per signed-in browser. Only a hash of the cookie is stored, so this table cannot sign anyone in.\nCREATE TABLE IF NOT EXISTS sessions (\n  token_hash TEXT PRIMARY KEY,\n  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,\n  created_at INTEGER NOT NULL,\n  seen_at    INTEGER NOT NULL,\n  expires_at INTEGER NOT NULL\n);\nCREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id);\n";

export const APPLICATIONS_SQL = "-- One row per person and opening, from \"found\" to \"applied\" (states and moves: src/core/applications.ts).\n-- The posting is copied in, because `jobs` drops a posting when its site closes it, and an application outlives that.\n-- WITHOUT ROWID keeps a person's rows together, and a new row counts as one write instead of three.\n\nCREATE TABLE IF NOT EXISTS applications (\n  user_id        TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,\n  id             TEXT NOT NULL,                 -- first 32 hex chars of sha256(opening key): one opening is one row\n  state          TEXT NOT NULL DEFAULT 'review',\n  score          INTEGER NOT NULL,\n  matched        TEXT NOT NULL,                 -- JSON list of skill names\n  missing        TEXT NOT NULL,                 -- JSON list of skill names\n  title          TEXT NOT NULL,\n  company        TEXT NOT NULL,\n  location       TEXT,\n  work_mode      TEXT NOT NULL,\n  source         TEXT NOT NULL,\n  credit_label   TEXT NOT NULL,\n  credit_url     TEXT NOT NULL,\n  url            TEXT NOT NULL,\n  apply_url      TEXT NOT NULL,\n  experience_min INTEGER,\n  posted_at      INTEGER,\n  description    TEXT NOT NULL,\n  added_at       INTEGER NOT NULL,\n  updated_at     INTEGER NOT NULL,\n  PRIMARY KEY (user_id, id)\n) WITHOUT ROWID;\n\n-- Every move of an application, so its whole way can be shown.\nCREATE TABLE IF NOT EXISTS application_events (\n  user_id        TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,\n  application_id TEXT NOT NULL,\n  number         INTEGER NOT NULL,              -- 1, 2, 3... within one application\n  at             INTEGER NOT NULL,\n  from_state     TEXT NOT NULL,\n  to_state       TEXT NOT NULL,\n  PRIMARY KEY (user_id, application_id, number)\n) WITHOUT ROWID;\n";

export const PROFILE_SQL = "-- What Nana knows about a person: the resume as checked facts, and their answers about skills.\n-- The resume's file is never stored, only its text sorted into fields (src/agents/facts.ts).\n\nCREATE TABLE IF NOT EXISTS profiles (\n  user_id    TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,\n  facts      TEXT NOT NULL,                     -- JSON, FactStore\n  source     TEXT NOT NULL,                     -- sha256 of the text it was read from, to notice a newer resume\n  updated_at INTEGER NOT NULL\n) WITHOUT ROWID;\n\n-- One answer per skill, asked once and used for every later job.\nCREATE TABLE IF NOT EXISTS skill_answers (\n  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,\n  key        TEXT NOT NULL,                     -- one name for all spellings of the skill\n  skill      TEXT NOT NULL,\n  has        INTEGER NOT NULL,                  -- 1 yes, 0 no\n  detail     TEXT,                              -- where it was used, in the person's own words\n  updated_at INTEGER NOT NULL,\n  PRIMARY KEY (user_id, key)\n) WITHOUT ROWID;\n\n-- What Nana worked out for one application, one row per kind (keywords, and later the resume, form answers and email).\n-- Kept apart from `applications`, so that the list never has to load it.\nCREATE TABLE IF NOT EXISTS application_data (\n  user_id        TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,\n  application_id TEXT NOT NULL,\n  kind           TEXT NOT NULL,\n  data           TEXT NOT NULL,                 -- JSON\n  updated_at     INTEGER NOT NULL,\n  PRIMARY KEY (user_id, application_id, kind)\n) WITHOUT ROWID;\n";

export const FORM_ANSWERS_SQL = "-- Answers a person gave on application forms and wants to use again.\n\nCREATE TABLE IF NOT EXISTS form_answers (\n  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,\n  key        TEXT NOT NULL,                     -- the question without case, spaces and signs\n  company    TEXT NOT NULL,                     -- empty when the answer is good for every employer\n  question   TEXT NOT NULL,\n  answer     TEXT NOT NULL,\n  updated_at INTEGER NOT NULL,\n  PRIMARY KEY (user_id, key, company)\n) WITHOUT ROWID;\n";

export const MISSING_JOBS_SQL = "-- Jobs that a company's own board did not list at its last good read. A job that is missing again at the next one is\n-- closed, and leaves `jobs` (closeMissing in src/worker/db.ts). Empty on most days, so it has no index of its own.\n-- To undo: DROP TABLE missing_jobs. Nothing else depends on it, and closed jobs then expire after 21 days as before.\n\nCREATE TABLE IF NOT EXISTS missing_jobs (\n  unit      TEXT NOT NULL,                      -- the ingest unit, one company board\n  id        TEXT NOT NULL,                      -- jobs.id\n  missed_at INTEGER NOT NULL,                   -- the first good read without it\n  PRIMARY KEY (unit, id)\n) WITHOUT ROWID;\n";

/** Every migration file with its SQL, oldest first. */
export const MIGRATIONS: readonly { file: string; sql: string }[] = [
  { file: "0001_init.sql", sql: SCHEMA_SQL },
  { file: "0002_accounts.sql", sql: ACCOUNTS_SQL },
  { file: "0003_applications.sql", sql: APPLICATIONS_SQL },
  { file: "0004_profile.sql", sql: PROFILE_SQL },
  { file: "0005_form_answers.sql", sql: FORM_ANSWERS_SQL },
  { file: "0006_missing_jobs.sql", sql: MISSING_JOBS_SQL },
];

/** One name from each migration is not enough: a deploy may add a table to a database that has all the older ones. */
const TABLES = ["jobs", "jobs_fts", "source_state", "usage_daily", "users", "sessions", "applications", "application_events", "profiles", "skill_answers", "application_data", "form_answers", "missing_jobs"];

/** Splits SQL into statements, dropping comment lines and keeping CREATE TRIGGER ... END; blocks whole. */
export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let current = "";
  for (const line of sql.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("--")) continue;
    current += `${line}\n`;
    const inTrigger = /CREATE TRIGGER/i.test(current);
    if ((inTrigger && /END;\s*$/.test(trimmed)) || (!inTrigger && /;\s*(--.*)?$/.test(trimmed))) {
      out.push(current.trim());
      current = "";
    }
  }
  return out;
}

// One check per database object per isolate. A failed attempt is forgotten so the next request retries.
const ready = new WeakMap<D1Database, Promise<void>>();

export function ensureSchema(db: D1Database): Promise<void> {
  let pending = ready.get(db);
  if (!pending) {
    pending = (async () => {
      const placeholders = TABLES.map(() => "?").join(", ");
      const row = await db
        .prepare(`SELECT COUNT(*) AS n FROM sqlite_master WHERE name IN (${placeholders})`)
        .bind(...TABLES)
        .first<{ n: number }>();
      if ((row?.n ?? 0) === TABLES.length) return;
      await db.batch(MIGRATIONS.flatMap(({ sql }) => splitStatements(sql)).map((statement) => db.prepare(statement)));
    })();
    pending.catch(() => ready.delete(db));
    ready.set(db, pending);
  }
  return pending;
}
