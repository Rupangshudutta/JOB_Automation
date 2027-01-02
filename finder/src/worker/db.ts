/**
 * All SQL lives here. Every statement uses bound parameters (.bind), never string
 * concatenation of user input, so search text cannot inject SQL.
 */
import type { JobRecord, RemoteScope, SourceStatus, WorkMode } from "../core/types";
import { dropFalseApex } from "../core/skills";
import { contentHash } from "../sources/normalize";

const DAY_MS = 86_400_000;
/** D1 allows at most 100 bound parameters per statement. */
const ID_CHUNK = 90;
/** Two reads must be this far apart to count as two. The schedule and someone's Refresh can read one board at the same moment. */
const MISSED_TWICE_MS = 3_600_000;

export interface JobRow {
  id: string;
  source: string;
  url: string;
  apply_url: string;
  title: string;
  company: string;
  location: string | null;
  work_mode: WorkMode;
  work_mode_inferred: number;
  countries: string;
  remote_scope: RemoteScope;
  in_india: number;
  international: number;
  skills: string;
  experience_min: number | null;
  posted_at: number | null;
  description: string;
  credit_label: string;
  credit_url: string;
}

export function rowToJob(row: JobRow): JobRecord {
  return {
    id: row.id,
    source: row.source,
    url: row.url,
    applyUrl: row.apply_url,
    title: row.title,
    company: row.company,
    location: row.location,
    workMode: row.work_mode,
    workModeInferred: row.work_mode_inferred === 1,
    countries: row.countries.split(",").filter(Boolean),
    remoteScope: row.remote_scope,
    inIndia: row.in_india === 1,
    international: row.international === 1,
    // Jobs stored before Dec 28, 2026 may hold a false "apex". Their source corrects them when it lists them again.
    skills: dropFalseApex(row.skills.split(" ").filter(Boolean), `${row.title}\n${row.description}`),
    experienceMin: row.experience_min,
    postedAt: row.posted_at,
    description: row.description,
    sourceCredit: { label: row.credit_label, url: row.credit_url },
  };
}

export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

export async function rowsWrittenToday(db: D1Database, now: number): Promise<number> {
  const row = await db.prepare("SELECT rows_written FROM usage_daily WHERE day = ?").bind(utcDay(now)).first<{ rows_written: number }>();
  return row?.rows_written ?? 0;
}

export async function addRowsWritten(db: D1Database, now: number, rows: number): Promise<void> {
  if (rows <= 0) return;
  await db
    .prepare("INSERT INTO usage_daily (day, rows_written) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET rows_written = rows_written + excluded.rows_written")
    .bind(utcDay(now), rows)
    .run();
}

export interface UpsertStats {
  received: number;
  inserted: number;
  updated: number;
  unchanged: number;
  rowsWritten: number;
}

const UPSERT_SQL = `INSERT INTO jobs (id, source, url, apply_url, title, company, location, work_mode, work_mode_inferred, countries,
  remote_scope, in_india, international, skills, experience_min, posted_at, description, credit_label, credit_url, content_hash,
  unit, first_seen_at, last_seen_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?22)
ON CONFLICT(id) DO UPDATE SET source = excluded.source, url = excluded.url, apply_url = excluded.apply_url, title = excluded.title,
  company = excluded.company, location = excluded.location, work_mode = excluded.work_mode,
  work_mode_inferred = excluded.work_mode_inferred, countries = excluded.countries, remote_scope = excluded.remote_scope,
  in_india = excluded.in_india, international = excluded.international, skills = excluded.skills,
  experience_min = excluded.experience_min, posted_at = excluded.posted_at, description = excluded.description,
  credit_label = excluded.credit_label, credit_url = excluded.credit_url, content_hash = excluded.content_hash,
  unit = excluded.unit, last_seen_at = excluded.last_seen_at`;

/**
 * Writes only what changed. A job whose content hash is unchanged costs one read;
 * its last_seen_at is refreshed at most once a day, so re-reading a feed every
 * hour does not burn the daily write budget.
 */
export async function upsertJobs(db: D1Database, jobs: readonly JobRecord[], unit: string, now: number): Promise<UpsertStats> {
  const stats: UpsertStats = { received: jobs.length, inserted: 0, updated: 0, unchanged: 0, rowsWritten: 0 };
  const unique = [...new Map(jobs.map((job) => [job.id, job])).values()];
  const existing = new Map<string, { content_hash: string; last_seen_at: number }>();
  for (let i = 0; i < unique.length; i += ID_CHUNK) {
    const ids = unique.slice(i, i + ID_CHUNK).map((job) => job.id);
    const placeholders = ids.map(() => "?").join(",");
    const { results } = await db
      .prepare(`SELECT id, content_hash, last_seen_at FROM jobs WHERE id IN (${placeholders})`)
      .bind(...ids)
      .all<{ id: string; content_hash: string; last_seen_at: number }>();
    for (const row of results) existing.set(row.id, row);
  }

  const statements: D1PreparedStatement[] = [];
  const touch: string[] = [];
  for (const job of unique) {
    const hash = await contentHash(job);
    const before = existing.get(job.id);
    if (before && before.content_hash === hash) {
      stats.unchanged++;
      if (now - before.last_seen_at > DAY_MS) touch.push(job.id);
      continue;
    }
    if (before) stats.updated++;
    else stats.inserted++;
    statements.push(
      db.prepare(UPSERT_SQL).bind(
        job.id, job.source, job.url, job.applyUrl, job.title, job.company, job.location, job.workMode,
        job.workModeInferred ? 1 : 0, job.countries.length ? `,${job.countries.join(",")},` : "", job.remoteScope,
        job.inIndia ? 1 : 0, job.international ? 1 : 0, job.skills.join(" "), job.experienceMin, job.postedAt,
        job.description, job.sourceCredit.label, job.sourceCredit.url, hash, unit, now,
      ),
    );
  }
  for (let i = 0; i < touch.length; i += ID_CHUNK) {
    const ids = touch.slice(i, i + ID_CHUNK);
    statements.push(
      db.prepare(`UPDATE jobs SET last_seen_at = ?, unit = ? WHERE id IN (${ids.map(() => "?").join(",")})`).bind(now, unit, ...ids),
    );
  }
  if (statements.length) {
    const results = await db.batch(statements);
    stats.rowsWritten = results.reduce((sum, result) => sum + (result.meta?.rows_written ?? 0), 0);
  }
  return stats;
}

/** Removes a unit's jobs that its source has not listed for `days` days (closed or expired postings). */
export async function expireJobs(db: D1Database, unit: string, now: number, days: number): Promise<number> {
  const result = await db.prepare("DELETE FROM jobs WHERE unit = ? AND last_seen_at < ?").bind(unit, now - days * DAY_MS).run();
  return result.meta?.rows_written ?? 0;
}

/**
 * For a board that always lists every open job: removes the jobs that are missing for the second good read in a row.
 * Call it only right after upsertJobs, and only when the board listed something. Every job that is on the board then
 * has a last_seen_at of at most a day ago, so an older one is not on it. One closed job costs two more rows written
 * than letting it expire.
 */
export async function closeMissing(db: D1Database, unit: string, now: number): Promise<{ closed: number; rowsWritten: number }> {
  const missing = "SELECT id FROM jobs WHERE unit = ?1 AND last_seen_at < ?2";
  const dayAgo = now - DAY_MS;
  const results = await db.batch([
    db.prepare(`DELETE FROM jobs WHERE id IN (${missing}) AND id IN (SELECT id FROM missing_jobs WHERE unit = ?1 AND missed_at <= ?3) RETURNING id`).bind(unit, dayAgo, now - MISSED_TWICE_MS),
    // Removed just now, or back on the board: then the count starts again.
    db.prepare(`DELETE FROM missing_jobs WHERE unit = ?1 AND id NOT IN (${missing})`).bind(unit, dayAgo),
    db.prepare(`INSERT OR IGNORE INTO missing_jobs (unit, id, missed_at) SELECT ?1, id, ?3 FROM jobs WHERE unit = ?1 AND last_seen_at < ?2`).bind(unit, dayAgo, now),
  ]);
  return { closed: results[0]!.results.length, rowsWritten: results.reduce((sum, result) => sum + (result.meta?.rows_written ?? 0), 0) };
}

export async function ensureUnits(db: D1Database, unitIds: readonly string[]): Promise<number> {
  if (unitIds.length === 0) return 0;
  // One statement with one parameter, however many units there are: D1 limits both per run.
  const result = await db.prepare("INSERT OR IGNORE INTO source_state (unit) SELECT value FROM json_each(?)").bind(JSON.stringify(unitIds)).run();
  return result.meta?.rows_written ?? 0;
}

/**
 * Takes the unit that was read longest ago, for one caller only: with two people pressing Refresh at once, each
 * gets another unit. `leastMs` says how long each unit must be left alone. A unit that failed keeps its back-off.
 */
export async function claimOldestUnit(db: D1Database, leastMs: Readonly<Record<string, number>>, now: number): Promise<string | null> {
  const row = await db
    .prepare(
      `UPDATE source_state SET last_run_at = ?1 WHERE unit = (
         SELECT s.unit FROM source_state s JOIN json_each(?2) least ON least.key = s.unit
         WHERE COALESCE(s.last_run_at, 0) <= ?1 - least.value AND (s.status IN ('ok', 'empty', 'never') OR s.next_run_at <= ?1)
         ORDER BY COALESCE(s.last_run_at, 0), s.unit LIMIT 1)
       RETURNING unit`,
    )
    .bind(now, JSON.stringify(leastMs))
    .first<{ unit: string }>();
  return row?.unit ?? null;
}

export async function listSourceStatus(db: D1Database, unitIds: readonly string[], notReady: ReadonlySet<string> = new Set()): Promise<SourceStatus[]> {
  const { results } = await db
    .prepare("SELECT unit, status, last_run_at, last_error, last_count FROM source_state ORDER BY unit")
    .all<{ unit: string; status: SourceStatus["status"]; last_run_at: number | null; last_error: string | null; last_count: number | null }>();
  const known = new Map(results.map((row) => [row.unit, row]));
  return unitIds.map((unit) => {
    const row = known.get(unit);
    if (notReady.has(unit)) return { unit, status: "skipped", lastRunAt: row?.last_run_at ?? null, lastError: "API key not set", lastCount: null };
    return {
      unit,
      status: row?.status ?? "never",
      lastRunAt: row?.last_run_at ?? null,
      lastError: row?.last_error ?? null,
      lastCount: row?.last_count ?? null,
    };
  });
}

export async function recordUnitRun(
  db: D1Database,
  unit: string,
  outcome: { status: SourceStatus["status"]; error: string | null; count: number | null },
  now: number,
  nextRunAt: number,
): Promise<number> {
  const result = await db
    .prepare(
      `INSERT INTO source_state (unit, status, last_run_at, next_run_at, last_error, last_count) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT(unit) DO UPDATE SET status = ?2, last_run_at = ?3, next_run_at = ?4, last_error = ?5, last_count = ?6`,
    )
    .bind(unit, outcome.status, now, nextRunAt, outcome.error, outcome.count)
    .run();
  return result.meta?.rows_written ?? 0;
}

export async function getJob(db: D1Database, id: string): Promise<JobRecord | null> {
  const row = await db.prepare("SELECT * FROM jobs WHERE id = ?").bind(id).first<JobRow>();
  return row ? rowToJob(row) : null;
}
