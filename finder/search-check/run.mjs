/**
 * Runs the fixed test sets through today's search and through the search by words and meaning, and prints both.
 *
 *   node search-check/run.mjs            needs vectors.json, psql, and an empty Postgres with pgvector (PGHOST, PGUSER, ...)
 *
 * Today's search is the site's own searchJobs() on SQLite. The new one is schema.sql plus newScore() below.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { SETS } from "./cases.mjs";
import { DIMENSIONS, jobText } from "./texts.mjs";
import { site } from "./site.mjs";

const NOW = Date.UTC(2026, 11, 29);
const DAY = 86_400_000;
const TOP = 5;
const here = (file) => new URL(file, import.meta.url);

/** The new score's parts, out of 100. The line of work still multiplies the total. */
export const WEIGHTS = { meaning: 35, skills: 25, title: 15, seniority: 15, recency: 10 };
/** The model's cosine for "nothing in common" and for "the same job". In between, meaning goes from 0 to 1. */
export const MEANING = { from: 0.3, to: 0.8 };

export function newScore(breakdown, cosine, weights = WEIGHTS, scale = MEANING) {
  const meaning = Math.min(1, Math.max(0, (cosine - scale.from) / (scale.to - scale.from)));
  const parts = { ...breakdown, meaning };
  return Math.round(breakdown.work * Object.entries(weights).reduce((sum, [part, weight]) => sum + weight * parts[part], 0));
}

// ---- Today's search ----

function sqliteWith(jobs) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(here("../migrations/0001_init.sql"), "utf8"));
  const add = sqlite.prepare(`INSERT INTO jobs (id, source, url, apply_url, title, company, location, work_mode, countries, remote_scope, in_india, international,
      skills, experience_min, posted_at, description, credit_label, credit_url, content_hash, unit, first_seen_at, last_seen_at)
    VALUES (?, 'test', ?, '', ?, ?, 'Remote', 'remote', '', 'worldwide', 1, 1, ?, ?, ?, ?, 'test', '', ?, 'test', 0, 0)`);
  for (const job of jobs) add.run(job.key, `https://example.test/${job.key}`, job.title, job.company, job.skills, job.expMin, NOW - job.days * DAY, job.description, job.key);
  // The two calls of D1 that a search makes.
  return {
    prepare(sql) {
      let args = [];
      const statement = { bind: (...values) => ((args = values), statement), all: async () => ({ results: sqlite.prepare(sql).all(...args) }) };
      return statement;
    },
  };
}

async function today(db, profile) {
  const { matches } = await site.searchJobs({ DB: db }, { profile, mode: "auto", where: [], how: ["remote"], includeUnclear: false, limit: 30, forNana: false }, NOW);
  return matches.map(({ job, score }) => ({ key: job.id, score }));
}

// ---- The new search ----

const text = (value) => (value === null ? "null" : `'${String(value).replaceAll("'", "''")}'`);
const list = (values) => `array[${values.map(text).join(",")}]::text[]`;
function psql(sql) {
  return execFileSync("psql", ["-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1"], { input: sql, encoding: "utf8", maxBuffer: 1 << 26, stdio: ["pipe", "pipe", "inherit"] }).trim();
}
const vector = (packed) => {
  const bytes = Buffer.from(packed, "base64");
  const numbers = Array.from(new Int8Array(bytes.buffer, bytes.byteOffset, bytes.length));
  if (numbers.length !== DIMENSIONS) throw new Error(`A vector has ${numbers.length} numbers.`);
  return `'[${numbers}]'`;
};

export function fillPostgres(jobs, vectors, kind) {
  psql(`drop table if exists job_search cascade;\n${readFileSync(here("schema.sql"), "utf8")}\n${jobs
    .map((job) => {
      const opening = jobText(job).split(" | text: ")[1];
      return `insert into job_search (id, source, title, company, work_mode, in_india, international, skills, experience_min, posted_at, opening, text_hash, embedding)
        values (${text(job.key)}, 'test', ${text(job.title)}, ${text(job.company)}, 'remote', true, true, ${list(job.skills.split(" ").filter(Boolean))}, ${job.expMin},
          to_timestamp(${(NOW - job.days * DAY) / 1000}), ${text(opening)}, '', ${vector(vectors[`job/${kind}/${job.key}`])});`;
    })
    .join("\n")}`);
}

/** Letters and digits only, joined by "or": nothing a visitor types can change the query. */
export function queryWords(profile) {
  const words = [...site.wantedRoles(profile).flatMap(site.titleTokens), ...profile.skills.slice(0, 16).flatMap((skill) => skill.name.toLowerCase().split(/\s+/))];
  return [...new Set(words.map((word) => word.toLowerCase().replace(/[^a-z0-9]/g, "")).filter((word) => word.length >= 2))].join(" | ");
}

/** What the database answers, before the score: [{ key, meaning }]. */
export function candidates(profile, packed) {
  const have = [...site.profileSkillSlugs(profile)];
  const rows = psql(`select coalesce(json_agg(json_build_object('key', id, 'meaning', meaning)), '[]')
    from search_jobs(${text(queryWords(profile))}, ${vector(packed)}, true, true, array['remote'], '{}'::text[], null, ${list(have)});`);
  return JSON.parse(rows);
}

export function breakdownOf(job, profile) {
  const roles = site.wantedRoles(profile);
  const have = site.profileSkillSlugs(profile);
  const title = site.titleSimilarity(job.title, roles);
  return {
    title,
    skills: site.skillCoverage(job.skills.split(" ").filter(Boolean), have),
    seniority: site.seniorityFit({ title: job.title, experienceMin: job.expMin }, profile.totalYears, profile.seniority),
    recency: site.recencyScore(NOW - job.days * DAY, NOW),
    work: site.workFit(job.title, roles, title, have),
  };
}

// ---- Marks ----

const gain = (marks) => marks.reduce((sum, mark, i) => sum + (2 ** mark - 1) / Math.log2(i + 2), 0);
export function mark(search, ranked) {
  const { want } = search;
  const right = Object.keys(want).filter((key) => want[key] >= 2);
  const keys = ranked.map(({ key }) => key);
  return {
    top: keys.slice(0, TOP).filter((key) => want[key] >= 2).length,
    possible: Math.min(TOP, right.length),
    order: Math.round((100 * gain(keys.slice(0, 10).map((key) => want[key] ?? 0))) / gain(Object.values(want).sort((a, b) => b - a).slice(0, 10))),
    missing: right.filter((key) => !keys.includes(key)),
  };
}

async function main() {
  const vectors = JSON.parse(readFileSync(here("vectors.json"), "utf8"));
  const [kind = "plain", searchKind = "plain"] = process.argv.slice(2);
  for (const [name, { jobs, searches }] of Object.entries(SETS)) {
    const db = sqliteWith(jobs);
    const byKey = new Map(jobs.map((job) => [job.key, job]));
    fillPostgres(jobs, vectors, kind);
    const totals = { today: [], new: [] };
    console.log(`\n# ${name === "tune" ? "Set 1, used to choose the weights" : "Set 2, only for checking"}: ${jobs.length} jobs, ${searches.length} searches`);
    for (const search of searches) {
      const before = await today(db, search.profile);
      const after = candidates(search.profile, vectors[`search/${searchKind}/${search.name}`])
        .map(({ key, meaning }) => ({ key, score: newScore(breakdownOf(byKey.get(key), search.profile), meaning) }))
        .sort((a, b) => b.score - a.score);
      const [was, is] = [mark(search, before), mark(search, after)];
      totals.today.push(was);
      totals.new.push(is);
      console.log(`\n${search.name}: ${was.top} -> ${is.top} of ${is.possible} right in the top ${TOP}, order ${was.order} -> ${is.order}`);
      for (const { key, score } of after.slice(0, TOP)) console.log(`  ${String(score).padStart(3)} ${search.want[key] >= 2 ? "right" : search.want[key] ? "near " : "WRONG"} ${byKey.get(key).title}`);
      if (is.missing.length) console.log(`  not found: ${is.missing.join(", ")}`);
    }
    const sum = (marks) => `${marks.reduce((n, m) => n + m.top, 0)} of ${marks.reduce((n, m) => n + m.possible, 0)} right in the top ${TOP}, order ${Math.round(marks.reduce((n, m) => n + m.order, 0) / marks.length)} of 100, ${marks.reduce((n, m) => n + m.missing.length, 0)} never shown`;
    console.log(`\nToday: ${sum(totals.today)}\nNew:   ${sum(totals.new)}`);
  }
}
if (process.argv[1] === new URL(import.meta.url).pathname) await main();
