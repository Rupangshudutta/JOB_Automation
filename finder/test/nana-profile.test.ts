/** A person's resume, answers and keywords in D1: saved, read back, corrected, forgotten, and never another person's. */
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getPlatformProxy } from "wrangler";
import { buildContent, untouchedDraft } from "../src/agents/draft";
import type { AboutMe } from "../src/core/profile-data";
import { upsertJobs } from "../src/worker/db";
import type { Env } from "../src/worker/env";
import { handleApi } from "../src/worker/index";
import { ensureSchema } from "../src/worker/schema";
import { ASHA, MEERA } from "./agents/people";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SITE = "http://localhost:8787";
const NOW = Date.UTC(2026, 11, 26, 12);
const JOB = "1".padStart(32, "0");
const SOURCE = "a".repeat(64);

let proxy: Awaited<ReturnType<typeof getPlatformProxy<Env>>>;
let env: Env;
let asha: string;
let meera: string;

async function call(cookie: string, method: string, path: string, body?: unknown, now = NOW) {
  const response = await handleApi(
    new Request(`${SITE}/api/nana${path}`, { method, headers: { Origin: SITE, Cookie: cookie }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), env, now,
  );
  return { status: response.status, data: (await response.json()) as any, cookie: response.headers.get("Set-Cookie")?.split(";")[0] ?? "" };
}
const about = async (cookie: string): Promise<AboutMe> => (await call(cookie, "GET", "/about")).data;
const kafka = { key: "kafka", skill: "Kafka", has: true, detail: "Sent order events at Acme." };

beforeAll(async () => {
  mkdirSync(`${ROOT}dist/web`, { recursive: true });
  proxy = await getPlatformProxy<Env>({ configPath: `${ROOT}wrangler.jsonc`, persist: false });
  env = { ...proxy.env, SEARCH_LIMITER: undefined, NANA_LIMITER: undefined, NANA: "on", NANA_DEV_SIGN_IN: "yes" } as Env;
  await ensureSchema(env.DB);
  await upsertJobs(env.DB, [{
    id: JOB, source: "lever", url: "https://jobs.test/1", applyUrl: "https://jobs.test/1", title: "Developer", company: "Globex", location: null, workMode: "remote", workModeInferred: false,
    countries: [], remoteScope: "worldwide", inIndia: true, international: true, skills: [], experienceMin: null, postedAt: NOW, description: "Kafka", sourceCredit: { label: "Lever", url: "https://lever.test" },
  }], "test", NOW);
});
beforeEach(async () => {
  for (const table of ["application_data", "application_events", "applications", "skill_answers", "profiles", "sessions", "users"]) await env.DB.prepare(`DELETE FROM ${table}`).run();
  asha = (await call("", "POST", "/session", { testName: "Asha" })).cookie;
  meera = (await call("", "POST", "/session", { testName: "Meera" })).cookie;
});
afterAll(async () => proxy?.dispose());

describe("the resume", () => {
  it("is empty at first, then comes back as it was saved, and a newer one takes its place", async () => {
    expect(await about(asha)).toEqual({ profile: null, answers: [], formAnswers: [] });
    expect((await call(asha, "PUT", "/profile", { facts: ASHA, source: SOURCE })).status).toBe(200);
    expect((await about(asha)).profile).toEqual({ facts: ASHA, source: SOURCE, updatedAt: NOW });
    await call(asha, "PUT", "/profile", { facts: MEERA, source: "b".repeat(64) }, NOW + 1);
    expect((await about(asha)).profile).toEqual({ facts: MEERA, source: "b".repeat(64), updatedAt: NOW + 1 });
  });

  it.each([{}, { facts: ASHA }, { facts: { ...ASHA, entries: "all" }, source: SOURCE }, { facts: { ...ASHA, summary: "x".repeat(70_000) }, source: SOURCE }])("is refused when it is wrong or far too long %#", async (body) => {
    expect((await call(asha, "PUT", "/profile", body)).status).toBe(400);
    expect((await about(asha)).profile).toBeNull();
  });
});

it("answers are kept once per skill, can be changed, and can be forgotten", async () => {
  const no = { key: "sap", skill: "SAP", has: false, detail: null };
  await call(asha, "PUT", "/answers", { answers: [no, kafka] });
  expect((await about(asha)).answers).toEqual([kafka, no]);
  await call(asha, "PUT", "/answers", { answers: [{ ...no, has: true, detail: "Payroll at Acme" }] });
  expect((await about(asha)).answers).toEqual([kafka, { key: "sap", skill: "SAP", has: true, detail: "Payroll at Acme" }]);
  await call(asha, "POST", "/answers/forget", { key: "sap" });
  expect((await about(asha)).answers).toEqual([kafka]);
  expect((await call(asha, "PUT", "/answers", { answers: [] })).status).toBe(400);
});

it("what a job asks for is stored with the job, and the list knows that it was read", async () => {
  const asks = { keywords: [{ term: "Kafka", must: true }], note: null };
  await call(asha, "POST", "/applications", { jobs: [{ id: JOB, score: 80, matched: [], missing: [] }] });
  const [job] = (await call(asha, "GET", "/applications")).data.applications;
  expect(job.read).toBe(false);
  expect((await call(asha, "GET", `/applications/${job.id}`)).data.asks).toBeNull();

  expect((await call(meera, "PUT", `/applications/${job.id}/keywords`, asks)).status).toBe(404);
  expect((await call(asha, "PUT", `/applications/${job.id}/keywords`, asks)).status).toBe(200);
  expect((await call(asha, "GET", `/applications/${job.id}`)).data).toMatchObject({ asks, read: true });
  expect((await call(asha, "GET", "/applications")).data.applications[0].read).toBe(true);
});

it("a tailored resume is stored whole with its job, and a wrong one is refused", async () => {
  await call(asha, "POST", "/applications", { jobs: [{ id: JOB, score: 80, matched: [], missing: [] }] });
  const [job] = (await call(asha, "GET", "/applications")).data.applications;
  const resume = { content: buildContent(untouchedDraft(ASHA), ASHA), score: 97, before: 71, missing: ["Kafka"], rounds: 2, tailored: true, note: null, factsFrom: NOW };
  const path = `/applications/${job.id}/resume`;
  expect((await call(asha, "GET", `/applications/${job.id}`)).data.resume).toBeNull();
  expect((await call(asha, "PUT", path, { ...resume, content: { ...resume.content, entries: "none" } })).status).toBe(400);
  expect((await call(meera, "PUT", path, resume)).status).toBe(404);
  expect((await call(asha, "PUT", path, resume)).status).toBe(200);
  expect((await call(asha, "GET", `/applications/${job.id}`)).data.resume).toEqual(resume);
});

it("answers on forms are kept once per question and employer, and what the form looked like stays with the job", async () => {
  const pay = { key: "expectedsalary", company: "", question: "Expected salary?", answer: "12 LPA" };
  const why = { key: "whyus", company: "acme", question: "Why us?", answer: "Your CPQ work." };
  expect((await call(asha, "PUT", "/form-answers", { answers: [pay, why] })).status).toBe(200);
  await call(asha, "PUT", "/form-answers", { answers: [{ ...pay, answer: "14 LPA" }, { ...pay, company: "acme", answer: "15 LPA" }] }, NOW + 5);
  expect((await about(asha)).formAnswers).toHaveLength(3);
  expect((await about(asha)).formAnswers).toContainEqual({ ...pay, answer: "14 LPA", updatedAt: NOW + 5 });
  expect((await about(meera)).formAnswers).toEqual([]);
  await call(meera, "POST", "/form-answers/forget", pay);
  await call(asha, "POST", "/form-answers/forget", { key: pay.key, company: "acme" });
  expect((await about(asha)).formAnswers.map((item: { answer: string }) => item.answer)).toEqual(["14 LPA", "Your CPQ work."]);
  expect((await call(asha, "PUT", "/form-answers", { answers: [{ ...pay, answer: "" }] })).status).toBe(400);
  expect(JSON.stringify((await call(asha, "GET", "/me/data")).data)).toContain("Your CPQ work.");

  await call(asha, "POST", "/applications", { jobs: [{ id: JOB, score: 80, matched: [], missing: [] }] });
  const [job] = (await call(asha, "GET", "/applications")).data.applications;
  const form = { url: "https://jobs.lever.co/a/b/apply", fields: [{ label: "Email", kind: "text", required: true, options: [], action: "fill", value: "a@b.c", suggestion: null, reason: "your resume", confirmed: false, ok: true, detail: "" }] };
  expect((await call(meera, "PUT", `/applications/${job.id}/form`, form)).status).toBe(404);
  expect((await call(asha, "PUT", `/applications/${job.id}/form`, { ...form, fields: [{ label: "x" }] })).status).toBe(400);
  expect((await call(asha, "PUT", `/applications/${job.id}/form`, form)).status).toBe(200);
  expect((await call(asha, "GET", `/applications/${job.id}`)).data.form).toEqual(form);
});

it("another person never sees it, and deleting the account takes all of it", async () => {
  await call(asha, "PUT", "/profile", { facts: ASHA, source: SOURCE });
  await call(asha, "PUT", "/answers", { answers: [kafka] });
  await call(meera, "PUT", "/answers", { answers: [{ ...kafka, has: false, detail: null }] });
  await call(meera, "POST", "/answers/forget", { key: "kafka" });
  expect(await about(meera)).toEqual({ profile: null, answers: [], formAnswers: [] });
  expect((await about(asha)).answers).toEqual([kafka]);

  const download = JSON.stringify((await call(asha, "GET", "/me/data")).data);
  for (const text of ["Cut PDF generation", "Sent order events"]) expect(download).toContain(text);
  await call(asha, "DELETE", "/me");
  expect(await env.DB.prepare("SELECT (SELECT COUNT(*) FROM profiles) + (SELECT COUNT(*) FROM skill_answers) AS left").first()).toEqual({ left: 0 });
});

it.each([["GET", "/about"], ["PUT", "/profile"], ["PUT", "/answers"], ["POST", "/answers/forget"], ["PUT", `/applications/${JOB}/keywords`], ["PUT", `/applications/${JOB}/resume`], ["PUT", `/applications/${JOB}/form`], ["PUT", "/form-answers"], ["POST", "/form-answers/forget"]])("needs a sign-in: %s %s", async (method, path) => {
  expect((await call("", method, path, method === "GET" ? undefined : {})).status).toBe(401);
});
