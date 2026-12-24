/**
 * The D1 schema, applied by the Worker itself the first time it touches the database.
 *
 * Why: a deploy from GitHub (Workers Builds) runs `wrangler deploy` only, and Wrangler creates
 * the D1 database automatically when wrangler.jsonc has no database_id. Nothing runs the
 * migration then, so the Worker makes sure the tables exist before its first query.
 *
 * SCHEMA_SQL must stay identical to migrations/0001_init.sql (a test checks this). Every
 * statement uses IF NOT EXISTS, so running it again, or running `wrangler d1 migrations apply`
 * after the Worker already created the tables, changes nothing.
 */

export const SCHEMA_SQL = "-- Job Finder index on Cloudflare D1 (SQLite).\n-- Facts about each job are stored once. Nothing here depends on who is searching:\n-- fit is computed per search, in the Worker, from the visitor's profile.\n-- Every statement is idempotent (IF NOT EXISTS): the Worker also applies this schema itself on first use\n-- (src/worker/schema.ts), so a Git-connected deploy works without a migration step.\n\nCREATE TABLE IF NOT EXISTS jobs (\n  id                 TEXT PRIMARY KEY,          -- first 32 hex chars of sha256(canonical url)\n  source             TEXT NOT NULL,             -- greenhouse, lever, ashby, himalayas, remoteok, adzuna\n  url                TEXT NOT NULL,\n  apply_url          TEXT NOT NULL,\n  title              TEXT NOT NULL,\n  company            TEXT NOT NULL,\n  location           TEXT,\n  work_mode          TEXT NOT NULL CHECK (work_mode IN ('remote', 'hybrid', 'office', 'unknown')),\n  work_mode_inferred INTEGER NOT NULL DEFAULT 0,\n  countries          TEXT NOT NULL DEFAULT '',  -- \",IN,US,\" so one country can be matched with LIKE\n  remote_scope       TEXT NOT NULL CHECK (remote_scope IN ('worldwide', 'countries', 'unknown', 'not_remote')),\n  in_india           INTEGER NOT NULL,          -- located in India, or remote and open to India\n  international      INTEGER NOT NULL,          -- located abroad, or remote and open beyond India\n  skills             TEXT NOT NULL DEFAULT '',  -- space-separated skill slugs from the dictionary\n  experience_min     INTEGER,\n  posted_at          INTEGER,                   -- epoch ms, as the source states it\n  description        TEXT NOT NULL DEFAULT '',  -- plain text, at most 6000 chars (Adzuna: excerpt only)\n  credit_label       TEXT NOT NULL,\n  credit_url         TEXT NOT NULL,\n  content_hash       TEXT NOT NULL,\n  unit               TEXT NOT NULL,             -- the ingest unit that last saw it\n  first_seen_at      INTEGER NOT NULL,\n  last_seen_at       INTEGER NOT NULL\n);\nCREATE INDEX IF NOT EXISTS jobs_scope_idx ON jobs (work_mode, in_india, international, posted_at DESC);\nCREATE INDEX IF NOT EXISTS jobs_unit_seen_idx ON jobs (unit, last_seen_at);\n\n-- Full-text index on what matters for relevance: title, company and skill slugs.\n-- Kept in step by the triggers below (external-content FTS5 table).\nCREATE VIRTUAL TABLE IF NOT EXISTS jobs_fts USING fts5(\n  title, company, skills,\n  content = 'jobs', content_rowid = 'rowid',\n  tokenize = 'unicode61 remove_diacritics 2'\n);\nCREATE TRIGGER IF NOT EXISTS jobs_ai AFTER INSERT ON jobs BEGIN\n  INSERT INTO jobs_fts (rowid, title, company, skills) VALUES (new.rowid, new.title, new.company, new.skills);\nEND;\nCREATE TRIGGER IF NOT EXISTS jobs_ad AFTER DELETE ON jobs BEGIN\n  INSERT INTO jobs_fts (jobs_fts, rowid, title, company, skills) VALUES ('delete', old.rowid, old.title, old.company, old.skills);\nEND;\nCREATE TRIGGER IF NOT EXISTS jobs_au AFTER UPDATE OF title, company, skills ON jobs BEGIN\n  INSERT INTO jobs_fts (jobs_fts, rowid, title, company, skills) VALUES ('delete', old.rowid, old.title, old.company, old.skills);\n  INSERT INTO jobs_fts (rowid, title, company, skills) VALUES (new.rowid, new.title, new.company, new.skills);\nEND;\n\n-- One row per ingest unit (a feed, a search, one company board).\nCREATE TABLE IF NOT EXISTS source_state (\n  unit         TEXT PRIMARY KEY,\n  status       TEXT NOT NULL DEFAULT 'never'\n               CHECK (status IN ('ok', 'empty', 'blocked', 'error', 'gone', 'skipped', 'never')),\n  last_run_at  INTEGER,\n  next_run_at  INTEGER NOT NULL DEFAULT 0,\n  last_error   TEXT,\n  last_count   INTEGER\n);\n\n-- D1 rows written per UTC day, so ingest stops before the Free plan's daily write limit.\nCREATE TABLE IF NOT EXISTS usage_daily (\n  day          TEXT PRIMARY KEY,                -- YYYY-MM-DD (UTC)\n  rows_written INTEGER NOT NULL DEFAULT 0\n);\n";

const TABLES = ["jobs", "jobs_fts", "source_state", "usage_daily"];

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
      await db.batch(splitStatements(SCHEMA_SQL).map((statement) => db.prepare(statement)));
    })();
    pending.catch(() => ready.delete(db));
    ready.set(db, pending);
  }
  return pending;
}
