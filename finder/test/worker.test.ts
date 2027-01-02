/**
 * Worker API and ingest against a real local D1 (Miniflare via wrangler's
 * getPlatformProxy), with the real migration applied. Network calls to job
 * sources are replaced by recorded fixtures, so the test is offline and stable.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPlatformProxy } from "wrangler";
import { matchesScope } from "../src/core/scope";
import type { CandidateProfile, SearchResponse } from "../src/core/types";
import type { Env } from "../src/worker/env";
import { handleApi } from "../src/worker/index";
import { checkOldestSource, runNextUnit } from "../src/worker/ingest";
import { isListed } from "../src/worker/listed";
import { splitStatements } from "../src/worker/schema";
import { scopeSql } from "../src/worker/search";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const NANA_FIXTURES = `${ROOT}../Nana/agents/tests/fixtures/`;
const NOW = Date.UTC(2026, 11, 24, 12);

let proxy: Awaited<ReturnType<typeof getPlatformProxy<Env>>>;
let env: Env;

const fixtureFetch = async (input: string): Promise<Response> => {
  const url = new URL(input);
  const file =
    url.hostname === "remoteok.com" ? "remoteok.json"
    : url.hostname === "himalayas.app" ? "himalayas_search.json"
    : url.hostname === "boards-api.greenhouse.io" ? "greenhouse.json"
    : url.hostname === "api.lever.co" ? "lever.json"
    : url.hostname === "api.ashbyhq.com" ? "ashby.json"
    : null;
  if (url.hostname === "api.adzuna.com") return new Response(readFileSync(`${ROOT}test/fixtures/adzuna.json`, "utf8"), { status: 200 });
  if (!file) return new Response("not found", { status: 404 });
  return new Response(readFileSync(NANA_FIXTURES + file, "utf8"), { status: 200 });
};

beforeAll(async () => {
  mkdirSync(`${ROOT}dist/web`, { recursive: true });
  proxy = await getPlatformProxy<Env>({ configPath: `${ROOT}wrangler.jsonc`, persist: false });
  env = { ...proxy.env, SEARCH_LIMITER: undefined, ADMIN_TOKEN: "test-token" } as Env;
  for (const statement of splitStatements(readFileSync(`${ROOT}migrations/0001_init.sql`, "utf8"))) {
    await env.DB.prepare(statement).run();
  }
});

afterAll(async () => {
  await proxy?.dispose();
});

const profile: CandidateProfile = {
  headline: "Salesforce Developer",
  targetRoles: ["Salesforce Developer"],
  skills: [{ name: "Salesforce", evidence: "" }, { name: "Apex", evidence: "" }, { name: "LWC", evidence: "" }],
  totalYears: 2,
  seniority: "mid",
  homeCountry: "IN",
};

async function search(body: unknown): Promise<{ status: number; data: SearchResponse & { error?: string } }> {
  const response = await handleApi(
    new Request("https://finder.test/api/search", { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
    env,
    NOW,
  );
  return { status: response.status, data: (await response.json()) as SearchResponse & { error?: string } };
}

describe("ingest", () => {
  it("runs every due unit once, then reports nothing due", async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 150; i++) {
      const report = await runNextUnit(env, fixtureFetch, NOW);
      if (report.unit === null) break;
      expect(seen.has(report.unit)).toBe(false);
      seen.add(report.unit);
    }
    expect(seen.has("remoteok")).toBe(true);
    expect([...seen].some((unit) => unit.startsWith("adzuna:"))).toBe(false); // no Adzuna key in this test: never takes a tick
    expect((await runNextUnit(env, fixtureFetch, NOW)).status).toBe("nothing due");

    const sources = await env.DB.prepare("SELECT unit, status, last_error FROM source_state").all<{ unit: string; status: string; last_error: string | null }>();
    const byUnit = new Map(sources.results.map((row) => [row.unit, row]));
    expect(byUnit.get("remoteok")?.status).toBe("ok");
    expect(byUnit.get("adzuna:in:software developer")).toMatchObject({ status: "never" });
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM jobs").first<{ n: number }>();
    expect(count!.n).toBeGreaterThan(10);
  });

  it("writes nothing for a feed that has not changed", async () => {
    const before = await env.DB.prepare("SELECT rows_written FROM usage_daily").first<{ rows_written: number }>();
    const report = await runNextUnit(env, fixtureFetch, NOW + 1000, "remoteok");
    expect(report.stats).toMatchObject({ inserted: 0, updated: 0, unchanged: 3, rowsWritten: 0 });
    const after = await env.DB.prepare("SELECT rows_written FROM usage_daily").first<{ rows_written: number }>();
    expect(after!.rows_written - before!.rows_written).toBe(1); // only the source_state row
  });

  it("runs an Adzuna unit once its key is set and keeps the key out of stored URLs", async () => {
    const keyed = { ...env, ADZUNA_APP_ID: "id", ADZUNA_APP_KEY: "secret-key" } as Env;
    const report = await runNextUnit(keyed, fixtureFetch, NOW + 1500, "adzuna:in:software developer");
    expect(report).toMatchObject({ status: "ok", stats: { inserted: 2 }, skipped: 1 });
    const rows = await env.DB.prepare("SELECT url FROM jobs WHERE source = 'adzuna'").all<{ url: string }>();
    expect(rows.results.length).toBe(2);
    expect(rows.results.every((row) => !row.url.includes("secret-key"))).toBe(true);
  });

  it("records a blocked source without failing", async () => {
    const blocked = async () => new Response("no", { status: 403 });
    const report = await runNextUnit(env, blocked, NOW + 2000, "ats:greenhouse:vercel");
    expect(report.status).toBe("blocked");
  });
});

describe("jobs that a company closed", () => {
  const HOUR = 3_600_000;
  const UNIT = "ats:lever:meesho";
  const link = (n: number) => `https://jobs.lever.co/meesho/closing-${n}`;
  const board = (...jobs: number[]) => async () => Response.json(jobs.map((n) => ({ id: `closing-${n}`, text: `Tester ${n}`, hostedUrl: link(n), categories: { location: "Bengaluru" }, description: "Testing." })));
  const read = (hours: number, fetcher: () => Promise<Response>) => runNextUnit(env, fetcher, NOW + hours * HOUR, UNIT);
  const left = async () => (await env.DB.prepare("SELECT title FROM jobs WHERE url LIKE '%/closing-%' ORDER BY title").all<{ title: string }>()).results.map((row) => row.title);
  const written = async () => (await env.DB.prepare("SELECT SUM(rows_written) AS n FROM usage_daily").first<{ n: number }>())!.n;
  afterAll(() => env.DB.batch([env.DB.prepare("DELETE FROM jobs WHERE url LIKE '%/closing-%'"), env.DB.prepare("DELETE FROM missing_jobs")]));

  it("leave after two good reads without them, and not after one", async () => {
    await read(0, board(1, 2, 3));
    const before = await written();
    expect(await read(23, board(1, 2))).toMatchObject({ status: "ok", closed: 0 });
    expect(await read(25, board(1, 2))).toMatchObject({ status: "ok", closed: 0 });
    // Two reads at nearly the same moment are one: the schedule and someone's Refresh.
    expect(await read(25.1, board(1, 2))).toMatchObject({ closed: 0 });
    expect(await left()).toEqual(["Tester 1", "Tester 2", "Tester 3"]);
    // Three times the unit's own row, jobs 1 and 2 seen again after a day, and one row that says job 3 is missing.
    expect((await written()) - before).toBeLessThanOrEqual(3 + 2 * 2 + 1);
    expect(await read(50, board(1, 2))).toMatchObject({ closed: 1 });
    expect(await left()).toEqual(["Tester 1", "Tester 2"]);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM missing_jobs").first()).toEqual({ n: 0 });
  });

  it("stay when the board fails, is empty, or lists them again in between", async () => {
    await read(75, board(1)); // job 2 is missing once
    for (const fault of [board(), async () => new Response("no", { status: 500 }), async () => new Response("no", { status: 404 })]) await read(100, fault);
    expect(await left()).toEqual(["Tester 1", "Tester 2"]);
    await read(101, board(1, 2));
    expect(await read(130, board(1))).toMatchObject({ closed: 0 }); // the count starts again
    expect(await left()).toEqual(["Tester 1", "Tester 2"]);
    expect(await read(155, board(1))).toMatchObject({ closed: 1 });
    expect(await left()).toEqual(["Tester 1"]);
  });

  it("stay in the index of a feed, which only gives its newest jobs", async () => {
    const jobs = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM jobs WHERE unit = 'remoteok'").first<{ n: number }>())!.n;
    const before = await jobs();
    const one = async () => Response.json((JSON.parse(readFileSync(`${NANA_FIXTURES}remoteok.json`, "utf8")) as unknown[]).slice(0, 2));
    for (const hours of [30, 60, 90]) await runNextUnit(env, one, NOW + hours * HOUR, "remoteok");
    expect(await jobs()).toBe(before);
  });

  it("are noticed once more before Nana starts to work on them", async () => {
    const job = (n: number, source = "lever") => ({ source, url: link(n) });
    expect(await isListed(env.DB, board(1, 5), job(1))).toBe(true);
    expect(await isListed(env.DB, board(5), job(1))).toBe(false); // closed since the last read
    expect(await isListed(env.DB, board(1), job(2))).toBe(false); // it has left the index
    expect(await isListed(env.DB, board(), job(1))).toBeNull();
    expect(await isListed(env.DB, async () => new Response("no", { status: 500 }), job(1))).toBeNull();
    for (const source of ["himalayas", "pasted"]) expect(await isListed(env.DB, board(5), job(1, source))).toBeNull();
  });
});

describe("Nana's Refresh", () => {
  const HOUR = 3_600_000;
  const state = (unit: string, lastRun: number, status = "ok", nextRun = NOW + 100 * HOUR) =>
    env.DB.prepare("UPDATE source_state SET last_run_at = ?, status = ?, next_run_at = ? WHERE unit = ?").bind(lastRun, status, nextRun, unit).run();
  const lastRun = async (unit: string) => (await env.DB.prepare("SELECT last_run_at FROM source_state WHERE unit = ?").bind(unit).first<{ last_run_at: number }>())!.last_run_at;
  const everyone = async (lastRunAt: number) => env.DB.prepare("UPDATE source_state SET last_run_at = ?, status = 'ok', next_run_at = ?").bind(lastRunAt, NOW + 100 * HOUR).run();
  let kept: unknown[];
  beforeAll(async () => (kept = (await env.DB.prepare("SELECT * FROM source_state").all()).results));
  afterAll(async () => {
    for (const row of kept as { unit: string; status: string; last_run_at: number | null; next_run_at: number }[]) {
      await env.DB.prepare("UPDATE source_state SET status = ?, last_run_at = ?, next_run_at = ? WHERE unit = ?").bind(row.status, row.last_run_at, row.next_run_at, row.unit).run();
    }
  });

  it("asks the source that waited longest, before its turn on the schedule, and then leaves it alone for an hour", async () => {
    await everyone(NOW - HOUR / 2);
    await state("ats:lever:palantir", NOW - 3 * HOUR);
    await state("remoteok", NOW - 2 * HOUR);
    expect(await checkOldestSource(env, fixtureFetch, NOW)).toMatchObject({ source: "Palantir", answered: true, full: false });
    expect(await checkOldestSource(env, fixtureFetch, NOW)).toMatchObject({ source: "Remote OK" });
    expect(await checkOldestSource(env, fixtureFetch, NOW)).toEqual({ source: null, answered: false, added: 0, full: false });
  });

  it("gives two people who press at once two different sources", async () => {
    await everyone(NOW - 2 * HOUR);
    const [first, second] = await Promise.all([checkOldestSource(env, fixtureFetch, NOW), checkOldestSource(env, fixtureFetch, NOW)]);
    expect(first.source).not.toBeNull();
    expect(first.source).not.toBe(second.source);
  });

  it("never asks Jobicy early, a source in its back-off, or one that may not be shown in Nana", async () => {
    await everyone(NOW);
    await state("jobicy:newest", NOW - 3 * HOUR);
    await state("ats:greenhouse:vercel", NOW - 9 * HOUR, "blocked");
    await state("adzuna:in:software developer", NOW - 99 * HOUR);
    const keyed = { ...env, ADZUNA_APP_ID: "id", ADZUNA_APP_KEY: "secret-key" } as Env;
    expect((await checkOldestSource(keyed, fixtureFetch, NOW)).source).toBeNull();
    await state("ats:greenhouse:vercel", NOW - 9 * HOUR, "blocked", NOW - 1);
    expect((await checkOldestSource(keyed, fixtureFetch, NOW)).source).toBe("Vercel");
  });

  it("goes on after a source that does not answer, and says when today's room is used up", async () => {
    await everyone(NOW);
    await state("remoteok", NOW - 2 * HOUR);
    expect(await checkOldestSource(env, async () => new Response("no", { status: 500 }), NOW)).toEqual({ source: "Remote OK", answered: false, added: 0, full: false });
    await state("arbeitnow", NOW - 2 * HOUR);
    const before = await lastRun("arbeitnow");
    expect(await checkOldestSource({ ...env, DAILY_WRITE_BUDGET: "0" } as Env, fixtureFetch, NOW)).toMatchObject({ full: true });
    expect(await lastRun("arbeitnow")).toBeGreaterThan(before);
  });
});

describe("API", () => {
  it("returns ranked, explained matches for a profile", async () => {
    const { status, data } = await search({ profile, mode: "auto" });
    expect(status).toBe(200);
    expect(data.matches.length).toBeGreaterThan(0);
    const top = data.matches[0]!;
    expect(top.matchedSkills).toContain("Salesforce");
    expect(top.job.sourceCredit.label).toBeTruthy();
    expect(top.scopeReason).toBeTruthy();
    expect(data.matches.some((match) => match.job.excerpt.length > 100)).toBe(true);
    expect(data.sources.length).toBeGreaterThan(5);
    expect(data.sources.find((source) => source.unit === "adzuna:in:software developer")).toMatchObject({ status: "skipped", lastError: "API key not set" });
  });

  it("applies the checkboxes exactly like core/scope.ts", async () => {
    for (const where of [[], ["india"], ["international"], ["india", "international"]]) {
      for (const how of [[], ["remote"], ["office"], ["hybrid", "office"]]) {
        for (const includeUnclear of [false, true]) {
          const choice = { where, how, includeUnclear } as Parameters<typeof scopeSql>[0];
          const { sql, params } = scopeSql(choice);
          const { results } = await env.DB.prepare(`SELECT work_mode, in_india, international FROM jobs j WHERE ${sql}`)
            .bind(...params)
            .all<{ work_mode: "remote" | "hybrid" | "office" | "unknown"; in_india: number; international: number }>();
          const { results: all } = await env.DB.prepare("SELECT work_mode, in_india, international FROM jobs")
            .all<{ work_mode: "remote" | "hybrid" | "office" | "unknown"; in_india: number; international: number }>();
          const expected = all.filter((row) =>
            matchesScope({ workMode: row.work_mode, inIndia: row.in_india === 1, international: row.international === 1 }, choice),
          );
          expect(results.length, JSON.stringify(choice)).toBe(expected.length);
        }
      }
    }
  });

  it("India + Remote/WFH only returns remote jobs open to India", async () => {
    const { data } = await search({ profile, mode: "auto", where: ["india"], how: ["remote"] });
    expect(data.matches.every((match) => match.job.workMode === "remote" && match.job.inIndia)).toBe(true);
  });

  it("role mode searches by the typed role", async () => {
    const { data } = await search({ profile: { ...profile, skills: [] }, mode: "role", text: "Engineer" });
    expect(data.matches.length).toBeGreaterThan(0);
  });

  it("rejects bad input with a clear error", async () => {
    expect((await search({ profile: { nope: true }, mode: "auto" })).status).toBe(400);
    const bad = await handleApi(new Request("https://finder.test/api/search", { method: "POST", body: "{" }), env, NOW);
    expect(bad.status).toBe(400);
  });

  it("protects the admin endpoint", async () => {
    const noAuth = await handleApi(new Request("https://finder.test/api/admin/ingest", { method: "POST" }), env, NOW);
    expect(noAuth.status).toBe(401);
    const hidden = await handleApi(new Request("https://finder.test/api/admin/ingest", { method: "POST" }), { ...env, ADMIN_TOKEN: undefined }, NOW);
    expect(hidden.status).toBe(404);
  });

  it("serves one job and the health check", async () => {
    const id = (await env.DB.prepare("SELECT id FROM jobs LIMIT 1").first<{ id: string }>())!.id;
    const job = await handleApi(new Request(`https://finder.test/api/jobs/${id}`), env, NOW);
    expect(job.status).toBe(200);
    const health = (await (await handleApi(new Request("https://finder.test/api/health"), { ...env, CF_VERSION_METADATA: { id: "v-123", tag: "", timestamp: "" } }, NOW)).json()) as { ok: boolean; jobs: number; version: string };
    expect(health.ok).toBe(true);
    expect(health.version).toBe("v-123"); // scripts/check-live.mjs compares this after a deploy
    expect(health.jobs).toBeGreaterThan(0);
  });
});
