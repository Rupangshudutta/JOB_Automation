/**
 * Scheduled ingest: each cron tick runs the single most overdue unit.
 *
 * Flow: pick unit -> check today's write budget -> fetch -> normalize -> upsert
 * changed jobs -> remove jobs the source stopped listing -> record status.
 * A failure is recorded on that unit (blocked / gone / error) and retried later
 * with a back-off; it never stops other units.
 */
import { normalizePosting } from "../sources/normalize";
import type { FetchLike } from "../sources/http";
import { SOURCES_NOT_IN_NANA } from "../core/applications";
import type { SourceCheck } from "../core/types";
import { SourceError } from "../sources/types";
import { addRowsWritten, claimOldestUnit, closeMissing, ensureUnits, expireJobs, recordUnitRun, rowsWrittenToday, upsertJobs, type UpsertStats } from "./db";
import type { Env } from "./env";
import { ensureSchema } from "./schema";
import { buildUnits, SOURCES, type Unit } from "./units";

const MINUTE = 60_000;
/** Below D1's 100,000 free writes a day, so that enough stays for what people do in Nana. */
export const DEFAULT_DAILY_WRITE_BUDGET = 60_000;

export interface IngestReport {
  unit: string | null;
  status: string;
  stats?: UpsertStats;
  skipped?: number;
  /** Jobs that a company took off its board. */
  closed?: number;
  expired?: number;
  error?: string;
}

export async function pickDueUnit(db: D1Database, units: readonly Unit[], now: number): Promise<Unit | null> {
  const ids = units.map((unit) => unit.id);
  if (ids.length === 0) return null;
  // Units that have never run have next_run_at = 0, so they go first.
  const row = await db
    .prepare("SELECT unit FROM source_state WHERE unit IN (SELECT value FROM json_each(?)) AND next_run_at <= ? ORDER BY next_run_at, unit LIMIT 1")
    .bind(JSON.stringify(ids), now)
    .first<{ unit: string }>();
  return units.find((unit) => unit.id === row?.unit) ?? null;
}

export async function runUnit(env: Env, unit: Unit, fetcher: FetchLike, now: number): Promise<IngestReport> {
  const budget = Number(env.DAILY_WRITE_BUDGET ?? DEFAULT_DAILY_WRITE_BUDGET);
  let written = 0;
  try {
    if ((await rowsWrittenToday(env.DB, now)) >= budget) {
      // Try again after midnight UTC, when the D1 daily counters reset.
      const tomorrow = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate() + 1);
      written += await recordUnitRun(env.DB, unit.id, { status: "skipped", error: "daily D1 write budget reached", count: null }, now, tomorrow);
      return { unit: unit.id, status: "skipped", error: "daily D1 write budget reached" };
    }

    const parsed = await unit.run(fetcher, env);
    if (parsed === null) {
      written += await recordUnitRun(env.DB, unit.id, { status: "skipped", error: "API key not set", count: null }, now, now + 24 * 60 * MINUTE);
      return { unit: unit.id, status: "skipped", error: "API key not set" };
    }

    const jobs = await Promise.all(parsed.postings.map((posting) => normalizePosting(posting)));
    const stats = await upsertJobs(env.DB, jobs, unit.id, now);
    written += stats.rowsWritten;
    // An empty answer can be a fault of the board, so it never closes anything. A failed read does not get this far.
    const missing = unit.listsAll && jobs.length > 0 ? await closeMissing(env.DB, unit.id, now) : null;
    written += missing?.rowsWritten ?? 0;
    const expired = jobs.length > 0 ? await expireJobs(env.DB, unit.id, now, SOURCES.expireAfterDays) : 0;
    written += expired;
    const status = jobs.length > 0 ? "ok" : "empty";
    written += await recordUnitRun(env.DB, unit.id, { status, error: null, count: jobs.length }, now, now + unit.everyMinutes * MINUTE);
    return { unit: unit.id, status, stats, skipped: parsed.skipped, ...(missing && { closed: missing.closed }), expired };
  } catch (error) {
    const kind = error instanceof SourceError ? error.kind : "error";
    const message = (error as Error).message.slice(0, 300);
    // Back off: a blocked or gone source is retried after 4 intervals, an error after 1.
    const wait = unit.everyMinutes * MINUTE * (kind === "error" ? 1 : 4);
    written += await recordUnitRun(env.DB, unit.id, { status: kind, error: message, count: null }, now, now + wait);
    return { unit: unit.id, status: kind, error: message };
  } finally {
    await addRowsWritten(env.DB, now, written);
  }
}

export async function runNextUnit(env: Env, fetcher: FetchLike, now: number, onlyUnit?: string): Promise<IngestReport> {
  await ensureSchema(env.DB);
  const units = buildUnits();
  await addRowsWritten(env.DB, now, await ensureUnits(env.DB, units.map((unit) => unit.id)));
  // Units missing their secrets never take a cron tick; /api/sources shows them as skipped.
  const ready = units.filter((unit) => unit.ready(env));
  const unit = onlyUnit ? (units.find((candidate) => candidate.id === onlyUnit) ?? null) : await pickDueUnit(env.DB, ready, now);
  if (!unit) return { unit: null, status: onlyUnit ? "unknown unit" : "nothing due" };
  return runUnit(env, unit, fetcher, now);
}

/** Nana's Refresh: asks the one source that has waited longest, if there is one that may be asked again already. */
export async function checkOldestSource(env: Env, fetcher: FetchLike, now: number): Promise<SourceCheck> {
  const units = buildUnits().filter((unit) => unit.ready(env) && !SOURCES_NOT_IN_NANA.includes(unit.id.split(":")[0]!));
  await addRowsWritten(env.DB, now, await ensureUnits(env.DB, units.map((unit) => unit.id)));
  const claimed = await claimOldestUnit(env.DB, Object.fromEntries(units.map((unit) => [unit.id, unit.leastMinutes * MINUTE])), now);
  const unit = units.find((candidate) => candidate.id === claimed);
  if (!unit) return { source: null, answered: false, added: 0, full: false };
  const report = await runUnit(env, unit, fetcher, now);
  return { source: unit.name, answered: report.status === "ok" || report.status === "empty", added: report.stats?.inserted ?? 0, full: report.status === "skipped" };
}
