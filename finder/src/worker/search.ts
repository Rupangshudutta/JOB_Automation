/**
 * POST /api/search: profile + checkboxes in, ranked jobs out.
 *
 * 1. SQL narrows the index: the checkbox rule (same as core/scope.ts) and a
 *    full-text match on role words and the profile's skills.
 * 2. TypeScript scores the candidates (core/score.ts), drops repeats (core/dedupe.ts) and returns the best.
 * The profile is used for this request only; nothing about the visitor is stored.
 */
import { SOURCES_NOT_IN_NANA } from "../core/applications";
import { dropRepeats } from "../core/dedupe";
import { profileSkillSlugs, rankJobs, wantedRoles } from "../core/score";
import { titleTokens } from "../core/text";
import type { SearchRequest, SearchResponse, SourceStatus } from "../core/types";
import { listSourceStatus, rowToJob, type JobRow } from "./db";
import type { Env } from "./env";
import { buildUnits } from "./units";

const CANDIDATE_LIMIT = 300;
const DAY_MS = 86_400_000;
/**
 * What scoring and the result list need. The description is cut to a little more than the
 * 280-character excerpt: loading 300 full descriptions (up to 6,000 characters each) on every
 * search would spend most of the Workers Free plan's 10 ms of CPU on data nobody sees.
 */
const RESULT_COLUMNS = `j.id, j.source, j.url, j.apply_url, j.title, j.company, j.location, j.work_mode, j.work_mode_inferred,
  j.countries, j.remote_scope, j.in_india, j.international, j.skills, j.experience_min, j.posted_at,
  substr(j.description, 1, 600) AS description, j.credit_label, j.credit_url`;

/** The checkbox rule as SQL. Keep in step with core/scope.ts (a test checks they agree). */
export function scopeSql(request: Pick<SearchRequest, "where" | "how" | "includeUnclear"> & Partial<Pick<SearchRequest, "forNana">>): { sql: string; params: (string | number)[] } {
  const parts: string[] = [];
  const params: (string | number)[] = [];

  const known: string[] = [];
  if (request.where.length === 0) known.push("(j.in_india = 1 OR j.international = 1)");
  else {
    if (request.where.includes("india")) known.push("j.in_india = 1");
    if (request.where.includes("international")) known.push("j.international = 1");
  }
  const unclearPlace = request.includeUnclear ? " OR (j.in_india = 0 AND j.international = 0)" : "";
  parts.push(`((${known.join(" OR ")})${unclearPlace})`);

  const modes = request.how.length ? request.how : ["remote", "hybrid", "office"];
  const modeSql = `j.work_mode IN (${modes.map(() => "?").join(",")})`;
  params.push(...modes);
  parts.push(request.includeUnclear ? `(${modeSql} OR j.work_mode = 'unknown')` : modeSql);

  if (request.forNana) {
    parts.push(`j.source NOT IN (${SOURCES_NOT_IN_NANA.map(() => "?").join(",")})`);
    params.push(...SOURCES_NOT_IN_NANA);
  }

  return { sql: parts.join(" AND "), params };
}

/** FTS5 query from role words and skill slugs. Tokens are reduced to [a-z0-9] and quoted, so user text cannot change the query's meaning. */
export function ftsQuery(terms: readonly string[]): string | null {
  const tokens = [...new Set(terms.map((term) => term.toLowerCase().replace(/[^a-z0-9]/g, "")).filter((token) => token.length >= 2))];
  return tokens.length ? tokens.slice(0, 24).map((token) => `"${token}"`).join(" OR ") : null;
}

/** Status of every configured unit; units without their secrets show as skipped. */
export async function sourceStatuses(db: D1Database, env: Env): Promise<SourceStatus[]> {
  const units = buildUnits();
  const notReady = new Set(units.filter((unit) => !unit.ready(env)).map((unit) => unit.id));
  return listSourceStatus(db, units.map((unit) => unit.id), notReady);
}

export async function searchJobs(env: Env, request: SearchRequest, now: number): Promise<SearchResponse> {
  const db = env.DB;
  const text = request.mode === "auto" ? undefined : request.text;
  const roles = wantedRoles(request.profile, text);
  const skills = [...profileSkillSlugs(request.profile)].slice(0, 16);
  const fts = ftsQuery([...roles.flatMap(titleTokens), ...skills]);
  const scope = scopeSql(request);
  const since = request.postedWithinDays ? now - request.postedWithinDays * DAY_MS : null;
  const recency = since !== null ? " AND (j.posted_at IS NULL OR j.posted_at >= ?)" : "";
  const recencyParams = since !== null ? [since] : [];

  let rows: JobRow[] = [];
  if (fts) {
    const { results } = await db
      .prepare(
        `SELECT ${RESULT_COLUMNS} FROM jobs_fts JOIN jobs j ON j.rowid = jobs_fts.rowid
         WHERE jobs_fts MATCH ? AND ${scope.sql}${recency}
         ORDER BY bm25(jobs_fts) LIMIT ${CANDIDATE_LIMIT}`,
      )
      .bind(fts, ...scope.params, ...recencyParams)
      .all<JobRow>();
    rows = results;
  }
  if (rows.length === 0) {
    // Nothing matched the words: fall back to the newest jobs in scope, ranked by the same score.
    const { results } = await db
      .prepare(`SELECT ${RESULT_COLUMNS} FROM jobs j WHERE ${scope.sql}${recency} ORDER BY j.posted_at DESC LIMIT ${CANDIDATE_LIMIT}`)
      .bind(...scope.params, ...recencyParams)
      .all<JobRow>();
    rows = results;
  }

  const ranked = rankJobs(rows.map(rowToJob), request.profile, text, now);
  const openings = dropRepeats(ranked);
  const matches = openings.slice(0, request.limit);
  const sources = await sourceStatuses(db, env);
  return { matches, candidates: rows.length, repeats: ranked.length - openings.length, sources };
}
