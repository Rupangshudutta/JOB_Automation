/** Jobs in Nana: adding, moving and never losing one, and never showing one to another person. Against a real local D1. */
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getPlatformProxy } from "wrangler";
import { canMove, LISTS, STATE_NAMES, STATES, type ApplicationDetail, type ApplicationState, type ApplicationSummary } from "../src/core/applications";
import type { JobRecord } from "../src/core/types";
import { upsertJobs } from "../src/worker/db";
import type { Env } from "../src/worker/env";
import { handleApi } from "../src/worker/index";
import { ensureSchema } from "../src/worker/schema";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SITE = "http://localhost:8787";
const NOW = Date.UTC(2026, 11, 26, 12);
const DAY = 86_400_000;

let proxy: Awaited<ReturnType<typeof getPlatformProxy<Env>>>;
let env: Env;
let asha: string;
let meera: string;

const id = (n: number): string => n.toString(16).padStart(32, "0");
const posting = (n: number, more: Partial<JobRecord> = {}): JobRecord => ({
  id: id(n), source: "greenhouse", url: `https://jobs.test/${n}`, applyUrl: `https://jobs.test/${n}/apply`, title: `Developer ${n}`, company: "Globex", location: "Kolkata",
  workMode: "hybrid", workModeInferred: false, countries: ["IN"], remoteScope: "not_remote", inIndia: true, international: false, skills: ["apex"], experienceMin: 2, postedAt: NOW - DAY,
  description: `Description ${n}`, sourceCredit: { label: "Greenhouse", url: "https://jobs.test" }, ...more,
});
const wanted = (n: number, score = 80) => ({ id: id(n), score, matched: ["Apex"], missing: ["LWC"] });

async function call(cookie: string, method: string, path: string, body?: unknown, now = NOW) {
  const response = await handleApi(
    new Request(`${SITE}/api/nana${path}`, { method, headers: { Origin: SITE, Cookie: cookie }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), env, now,
  );
  return { status: response.status, data: (await response.json()) as any, cookie: response.headers.get("Set-Cookie")?.split(";")[0] ?? "" };
}
const signIn = async (testName: string): Promise<string> => (await call("", "POST", "/session", { testName })).cookie;
const add = (cookie: string, ...jobs: ReturnType<typeof wanted>[]) => call(cookie, "POST", "/applications", { jobs });
const list = async (cookie: string): Promise<ApplicationSummary[]> => (await call(cookie, "GET", "/applications")).data.applications;
const move = (cookie: string, application: string, from: ApplicationState, to: ApplicationState, now = NOW) => call(cookie, "POST", `/applications/${application}/state`, { from, to }, now);

beforeAll(async () => {
  mkdirSync(`${ROOT}dist/web`, { recursive: true });
  proxy = await getPlatformProxy<Env>({ configPath: `${ROOT}wrangler.jsonc`, persist: false });
  env = { ...proxy.env, SEARCH_LIMITER: undefined, NANA_LIMITER: undefined, NANA: "on", NANA_DEV_SIGN_IN: "yes" } as Env;
  await ensureSchema(env.DB);
  await upsertJobs(env.DB, [
    ...Array.from({ length: 60 }, (_, n) => posting(n + 1)),
    posting(100, { title: "Apex Developer", company: "Acme Inc" }),
    posting(101, { title: "Apex Developer (Remote)", company: "ACME", source: "remoteok" }),
  ], "test", NOW);
});
beforeEach(async () => {
  for (const table of ["application_events", "applications", "sessions", "users"]) await env.DB.prepare(`DELETE FROM ${table}`).run();
  asha = await signIn("Asha");
  meera = await signIn("Meera");
});
afterAll(async () => proxy?.dispose());

describe("the states", () => {
  it("each belong to one list that the screen shows", () => {
    const lists = LISTS.map((item) => item.id) as string[];
    for (const state of STATE_NAMES) expect(lists).toContain(STATES[state].list);
  });
  it("only lead to states that exist, and every job can still be applied to or rejected", () => {
    for (const state of STATE_NAMES) for (const next of STATES[state].next) expect(STATE_NAMES).toContain(next);
    for (const state of STATE_NAMES.filter((name) => STATES[name].list === "progress")) expect([canMove(state, "applied"), canMove(state, "rejected")]).toEqual([true, true]);
  });
});

describe("adding jobs", () => {
  it("copies the posting, best match first", async () => {
    expect((await add(asha, wanted(1, 60), wanted(2, 90))).data).toEqual({ added: 2, known: 0 });
    const jobs = await list(asha);
    expect(jobs.map((job) => [job.title, job.score, job.state])).toEqual([["Developer 2", 90, "review"], ["Developer 1", 60, "review"]]);
    expect(jobs[0]).toMatchObject({ company: "Globex", url: "https://jobs.test/2", matched: ["Apex"], missing: ["LWC"], credit: { label: "Greenhouse" } });
  });

  it("keeps an application after the site drops the posting", async () => {
    await upsertJobs(env.DB, [posting(200)], "gone", NOW);
    await add(asha, wanted(200));
    await env.DB.prepare("DELETE FROM jobs WHERE id = ?").bind(id(200)).run();
    const [job] = await list(asha);
    expect((await call(asha, "GET", `/applications/${job!.id}`)).data.description).toBe("Description 200");
  });

  it("adds an opening once, even from two sites, and never brings back a rejected one", async () => {
    await add(asha, wanted(100));
    const [job] = await list(asha);
    await move(asha, job!.id, "review", "rejected");
    expect((await add(asha, wanted(100), wanted(101))).data).toEqual({ added: 0, known: 2 });
    expect((await list(asha)).map((item) => item.state)).toEqual(["rejected"]);
  });

  it("skips a posting that has closed since the search", async () => {
    expect((await add(asha, wanted(999), wanted(1))).data).toEqual({ added: 1, known: 0 });
  });

  it("stops at the daily limit with a sentence, and goes on the next day", async () => {
    for (let round = 0; round < 3; round++) {
      await env.DB.prepare(
        `INSERT INTO applications SELECT user_id, id || ${round}, state, score, matched, missing, title, company, location, work_mode, source, credit_label, credit_url, url, apply_url,
         experience_min, posted_at, description, added_at, updated_at FROM applications`,
      ).run();
      if (round === 0) await add(asha, ...Array.from({ length: 50 }, (_, n) => wanted(n + 1)));
    }
    expect(await list(asha)).toHaveLength(150 + 50);
    expect(await add(asha, wanted(60))).toMatchObject({ status: 429, data: { error: expect.stringContaining("24 hours") } });
    expect((await call(asha, "POST", "/applications", { jobs: [wanted(60)] }, NOW + 2 * DAY)).data).toEqual({ added: 1, known: 0 });
  });

  it.each([{}, { jobs: [] }, { jobs: [{ ...wanted(1), id: "../../me" }] }, { jobs: [{ ...wanted(1), score: 1000 }] }, { jobs: Array.from({ length: 51 }, (_, n) => wanted(n)) }, "x"])("refuses a wrong request %#", async (body) => {
    expect(await call(asha, "POST", "/applications", body)).toMatchObject({ status: 400, data: { error: expect.any(String) } });
  });
});

describe("moving a job", () => {
  let job: string;
  beforeEach(async () => {
    await add(asha, wanted(1));
    job = (await list(asha))[0]!.id;
  });

  it("is always in the list with its new state, and its history has every step", async () => {
    const way: ApplicationState[] = ["review", "approved", "questions", "tailoring", "resume_ready", "ready_to_apply", "filling", "needs_answers", "filling", "ready_to_submit", "applied", "interview", "closed"];
    for (let step = 1; step < way.length; step++) {
      expect(await move(asha, job, way[step - 1]!, way[step]!, NOW + step)).toMatchObject({ status: 200, data: { state: way[step] } });
      expect((await list(asha)).map((item) => [item.id, item.state])).toEqual([[job, way[step]]]); // the job that once vanished after its questions
    }
    const detail = (await call(asha, "GET", `/applications/${job}`)).data as ApplicationDetail;
    expect(detail.history.map((item) => item.to)).toEqual(way);
    expect(detail.history.map((item) => item.from)).toEqual([null, ...way.slice(0, -1)]);
    expect(detail.updatedAt).toBe(NOW + way.length - 1);
  });

  it("refuses a step that skips the way, and says where the job is", async () => {
    expect(await move(asha, job, "review", "applied")).toMatchObject({ status: 409, data: { state: "review", error: expect.stringContaining("To review") } });
    expect((await call(asha, "GET", `/applications/${job}`)).data.history).toHaveLength(1);
  });

  it("lets only one of two open tabs win", async () => {
    const [first, second] = await Promise.all([move(asha, job, "review", "approved"), move(asha, job, "review", "rejected")]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    expect((await call(asha, "GET", `/applications/${job}`)).data.history).toHaveLength(2);
  });

  it("answers 404 for a job that is in nobody's list, and 400 for a state that does not exist", async () => {
    expect((await move(asha, id(77), "review", "approved")).status).toBe(404);
    expect((await call(asha, "POST", `/applications/${job}/state`, { from: "review", to: "won" })).status).toBe(400);
  });
});

describe("another person", () => {
  it("cannot see, open, move or download it, even with its id, and keeps their own after a deletion", async () => {
    await add(asha, wanted(1));
    await add(meera, wanted(1, 40), wanted(2));
    const [mine] = await list(asha);
    await move(asha, mine!.id, "review", "approved");

    // Both have the same opening, so the ids are equal. Each still has only their own row.
    expect((await list(meera)).map((job) => [job.score, job.state])).toEqual([[80, "review"], [40, "review"]]);
    expect((await call(meera, "GET", `/applications/${mine!.id}`)).data.history).toHaveLength(1);
    await add(asha, wanted(3));
    const hers = (await list(asha)).find((job) => job.title === "Developer 3")!;
    expect((await call(meera, "GET", `/applications/${hers.id}`)).status).toBe(404);
    expect((await move(meera, hers.id, "review", "rejected")).status).toBe(404);
    expect(JSON.stringify((await call(meera, "GET", "/me/data")).data)).not.toContain("Developer 3");

    await call(asha, "DELETE", "/me");
    const left = await env.DB.prepare("SELECT (SELECT COUNT(*) FROM applications) AS jobs, (SELECT COUNT(*) FROM application_events) AS events").first();
    expect(left).toEqual({ jobs: 2, events: 0 });
  });

  it.each([["GET", "/applications"], ["POST", "/applications"], ["GET", `/applications/${id(1)}`], ["POST", `/applications/${id(1)}/state`]])("needs a sign-in: %s %s", async (method, path) => {
    expect((await call("", method, path, method === "POST" ? {} : undefined)).status).toBe(401);
  });
});
