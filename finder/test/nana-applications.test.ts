/** Jobs in Nana: adding, moving and never losing one, and never showing one to another person. Against a real local D1. */
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getPlatformProxy } from "wrangler";
import { canMove, LISTS, SOURCES_NOT_IN_NANA, STATE_NAMES, STATES, type ApplicationDetail, type ApplicationState, type ApplicationSummary } from "../src/core/applications";
import type { JobRecord, SearchResponse } from "../src/core/types";
import { upsertJobs } from "../src/worker/db";
import type { Env } from "../src/worker/env";
import worker, { handleApi } from "../src/worker/index";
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

  it("never holds a job from a source that does not allow a page behind a sign-in, even when asked by hand", async () => {
    await upsertJobs(env.DB, SOURCES_NOT_IN_NANA.map((source, n) => posting(300 + n, { source })), "not-in-nana", NOW);
    expect((await add(asha, wanted(300), wanted(301), wanted(1))).data).toEqual({ added: 1, known: 0 });
    expect((await list(asha)).map((job) => job.source)).toEqual(["greenhouse"]);
  });

  it("the search for Nana leaves those sources out before it counts, and Find jobs still shows them", async () => {
    const search = async (forNana: boolean): Promise<string[]> => {
      const body = { profile: { headline: "Kotlin Developer", targetRoles: ["Kotlin Developer"], skills: [], totalYears: 3, seniority: "mid", homeCountry: "IN" }, mode: "auto", where: ["india"], how: ["hybrid"], limit: 2, forNana };
      const response = await handleApi(new Request(`${SITE}/api/search`, { method: "POST", body: JSON.stringify(body) }), env, NOW);
      return ((await response.json()) as SearchResponse).matches.map((match) => match.job.source);
    };
    const kotlin = (n: number, source: string, postedAt: number) => posting(n, { source, title: `Kotlin Developer ${n}`, company: `Company ${n}`, postedAt });
    await upsertJobs(env.DB, [kotlin(400, "adzuna", NOW), kotlin(401, "adzuna", NOW), kotlin(402, "lever", NOW - 20 * DAY), kotlin(403, "lever", NOW - 20 * DAY)], "kotlin", NOW);
    expect(await search(false)).toContain("adzuna");
    expect(await search(true)).toEqual(["lever", "lever"]);
  });

  it("corrects how well a job fits, only for its owner, and leaves its state alone", async () => {
    await add(asha, wanted(1, 79), wanted(2, 70));
    const [job] = await list(asha);
    await move(asha, job!.id, "review", "approved");
    const fit = { score: 59, matched: ["CI/CD"], missing: [] };
    expect((await call(meera, "PUT", `/applications/${job!.id}/fit`, fit)).status).toBe(404);
    expect((await call(asha, "PUT", `/applications/${job!.id}/fit`, { ...fit, score: 101 })).status).toBe(400);
    expect((await call(asha, "PUT", `/applications/${job!.id}/fit`, fit)).status).toBe(200);
    expect((await list(asha)).map(({ score, matched, state }) => [score, matched, state])).toEqual([[70, ["Apex"], "review"], [59, ["CI/CD"], "approved"]]);
  });

  it("the search does not trust a false Apex that was stored earlier", async () => {
    const body = { profile: { headline: null, targetRoles: ["Cobol Developer"], skills: [{ name: "Apex" }], totalYears: 3, seniority: "mid", homeCountry: "IN" }, mode: "auto", where: ["india"], how: ["hybrid"], limit: 50 };
    await upsertJobs(env.DB, [posting(500, { title: "Cobol Developer", description: "We go to the APEX Expo.", skills: ["apex", "linux"] }), posting(501, { title: "Cobol Developer II", company: "Initech", skills: ["apex", "soql"] })], "cobol", NOW);
    const response = await handleApi(new Request(`${SITE}/api/search`, { method: "POST", body: JSON.stringify(body) }), env, NOW);
    const found = new Map(((await response.json()) as SearchResponse).matches.map((match) => [match.job.title, match.matchedSkills]));
    expect([found.get("Cobol Developer"), found.get("Cobol Developer II")]).toEqual([[], ["Apex"]]);
  });

  it("skips a posting that has closed since the search", async () => {
    expect((await add(asha, wanted(999), wanted(1))).data).toEqual({ added: 1, known: 0 });
  });

  it("has no limit per person", async () => {
    await add(asha, ...Array.from({ length: 50 }, (_, n) => wanted(n + 1)));
    await env.DB.prepare(
      `INSERT INTO applications SELECT user_id, lower(hex(randomblob(16))), state, score, matched, missing, title, company, location, work_mode, source, credit_label, credit_url, url, apply_url,
       experience_min, posted_at, description, added_at, updated_at FROM applications, json_each(?)`,
    ).bind(JSON.stringify(Array.from({ length: 21 }, (_, n) => n))).run();
    expect((await list(asha)).length).toBeGreaterThan(1000);
    expect((await add(asha, wanted(60))).data).toEqual({ added: 1, known: 0 });
  });

  it.each([{}, { jobs: [] }, { jobs: [{ ...wanted(1), id: "../../me" }] }, { jobs: [{ ...wanted(1), score: 1000 }] }, { jobs: Array.from({ length: 51 }, (_, n) => wanted(n)) }, "x"])("refuses a wrong request %#", async (body) => {
    expect(await call(asha, "POST", "/applications", body)).toMatchObject({ status: 400, data: { error: expect.any(String) } });
  });
});

describe("a pasted job", () => {
  const pasted = (more: object = {}) => ({
    title: "Salesforce Developer", company: "Vandelay", location: "Kolkata, India", url: "https://www.linkedin.com/jobs/view/123", description: "We need Apex. ".repeat(20),
    workMode: "hybrid", experienceMin: 2, fit: { score: 77, matched: ["Apex"], missing: [] }, ...more,
  });
  const paste = (cookie: string, more: object = {}) => call(cookie, "POST", "/applications/pasted", pasted(more));

  it("is in the list of the person who pasted it, in nobody else's, and never in the search", async () => {
    const { data } = await paste(asha);
    expect(data).toEqual({ id: expect.stringMatching(/^[a-f0-9]{32}$/), added: true });
    const detail = (await call(asha, "GET", `/applications/${data.id}`)).data as ApplicationDetail;
    expect(detail).toMatchObject({ state: "review", source: "pasted", score: 77, credit: { label: "linkedin.com", url: "https://www.linkedin.com" }, applyUrl: "https://www.linkedin.com/jobs/view/123", description: pasted().description.trim() });
    expect((await list(meera)).some((job) => job.id === data.id)).toBe(false);
    expect((await call(meera, "GET", `/applications/${data.id}`)).status).toBe(404);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM jobs WHERE company = 'Vandelay'").first("n")).toBe(0);
  });

  it("is the same opening when it is pasted again, or was rejected", async () => {
    const { data } = await paste(asha);
    await move(asha, data.id, "review", "rejected");
    expect((await paste(asha, { title: "salesforce developer ", url: "https://www.naukri.com/job-listings-1" })).data).toEqual({ id: data.id, added: false });
    expect((await list(asha)).find((job) => job.id === data.id)!.state).toBe("rejected");
  });

  it("is refused without a safe link, or when something is missing or far too long", async () => {
    for (const wrong of [{ url: "javascript:alert(1)" }, { url: "http://a.test/1" }, { title: "" }, { description: "x".repeat(20_001) }, { fit: { score: 101, matched: [], missing: [] } }]) expect((await paste(asha, wrong)).status).toBe(400);
    expect((await call("", "POST", "/applications/pasted", pasted())).status).toBe(401);
    expect((await paste(meera, { description: "ক".repeat(20_000) })).data.added).toBe(true); // three bytes for each letter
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

it("says when it works again after the free plan's daily limit is used up", async () => {
  const limit = "D1_ERROR: Your account has exceeded D1's free tier daily row write limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue.";
  const full = { ...env, DB: { prepare: () => { throw new Error(limit); } } } as unknown as Env;
  const response = await worker.fetch!(new Request(`${SITE}/api/jobs/${id(1)}`) as never, full);
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: expect.stringContaining("5:30 AM in India") });
});

describe("asking the job sources", () => {
  it("is only for people who signed in", async () => {
    expect((await call("", "POST", "/sources/check", {})).status).toBe(401);
  });
});
