// @vitest-environment happy-dom
/** Go with AI: what reaches Nana, what never leaves the browser, and what the visitor is told. */
import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Run, RunJob, RunRequest } from "../../src/web/nana";
import { jobState, stillMoving } from "../../src/web/nana";

const html = readFileSync(`${process.cwd()}/src/web/index.html`, "utf8");
const NANA = "http://127.0.0.1:3000/api/runs";
const RESUME = "Asha Rao\nSalesforce Developer\nasha@example.com\nKolkata, India\n3 years of experience with Apex, LWC and SOQL";

const match = (id: string, title: string) => ({
  score: 80, breakdown: { skills: 1, title: 1, seniority: 1, recency: 1 }, matchedSkills: ["Apex"], missingSkills: ["Kafka"], scopeReason: "Remote",
  job: { id, source: "greenhouse", url: `https://job-boards.greenhouse.io/acme/jobs/${id}`, applyUrl: `https://job-boards.greenhouse.io/acme/jobs/${id}`, title, company: "Acme",
    location: "Remote", postedAt: Date.UTC(2026, 11, 20), excerpt: "Short text.", sourceCredit: { label: "Greenhouse", url: "https://example.com" } },
});
const OPEN = match("a".repeat(32), "Apex Developer");
const CLOSED = match("b".repeat(32), "LWC Developer");

const runJob = (part: Partial<RunJob> = {}): RunJob => ({ position: 1, title: "Apex Developer", company: "Acme", url: "https://example.com/1", state: "waiting", reason: null, fitScore: null, applicationStatus: null, openQuestions: 0, ...part });
const run = (part: Partial<Run> = {}): Run => ({
  id: "7b0f8a52-1c1e-4f3e-9a51-0c3f5d2e8b11", status: "running", message: null, applicant: null, limits: { jobs: 5, tokens: 60000, deadlineAt: "" }, tokensUsed: 0, tokensEstimated: false, jobs: [runJob()], ...part,
});

let nana: { on: boolean; start: () => Response; read: () => Run };
let calls: { url: string; method: string; body: string }[] = [];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeAll(async () => {
  document.body.innerHTML = html.slice(html.indexOf("<body>") + 6, html.indexOf("</body>"));
  localStorage.setItem("jobfinder.llm", JSON.stringify({ mode: "cloud", baseUrl: "https://api.anthropic.com", model: "claude-opus-5-6", apiKey: "made-up-key", remember: true }));
  vi.stubGlobal("fetch", async (input: string | Request, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input.url;
    calls.push({ url, method: init.method ?? "GET", body: String(init.body ?? "") });
    if (url.startsWith(NANA)) {
      if (!nana.on) throw new TypeError("Failed to fetch");
      if (url === `${NANA}/ready`) return json({ ok: true, app: "nana" });
      if (url === NANA) return nana.start();
      return json(url.endsWith("/stop") ? run({ status: "stopped", message: "You stopped the run." }) : nana.read());
    }
    if (url === "/api/search") return json({ matches: [OPEN, CLOSED], candidates: 2, sources: [] });
    if (url === `/api/jobs/${OPEN.job.id}`) return json({ ...OPEN.job, description: "The whole description." });
    if (url.startsWith("/api/jobs/")) return json({ error: "Job not found." }, 404);
    return json({ turnstileSiteKey: null });
  });
  await import("../../src/web/main");
  $<HTMLTextAreaElement>("paste").value = RESUME;
  $("use-paste").click();
  await flush();
});

beforeEach(() => {
  calls = [];
  nana = { on: true, start: () => json(run(), 201), read: () => run({ status: "done", message: "Checked every job." }) };
});

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const flush = () => new Promise((resolve) => setTimeout(resolve, 30));
const press = async () => {
  $("go-ai").click();
  await flush();
};
const status = () => $("auto-status").textContent!;

describe("Go with AI", () => {
  it("sits next to Find jobs", () => {
    expect($("go-ai").previousElementSibling!.id).toBe("search");
  });

  it("checks for Nana before it searches or spends anything, and says how to start it", async () => {
    nana.on = false;
    await press();
    expect(calls.map((call) => call.url)).toEqual([`${NANA}/ready`]);
    expect(status()).toContain("Nana did not answer");
    expect($("nana-help").hidden).toBe(false);
    expect($("nana-help").textContent).toContain("start-nana.bat");
  });

  it("hands Nana the resume from this page, the full descriptions, the limits and the AI", async () => {
    $<HTMLInputElement>("auto-jobs").value = "3";
    await press();
    const sent = JSON.parse(calls.find((call) => call.url === NANA)!.body) as RunRequest;
    expect(sent.resume).toEqual({ name: "the pasted text", text: RESUME });
    expect(sent.jobs.map((job) => [job.title, job.description, job.skills])).toEqual([["Apex Developer", "The whole description.", ["Apex", "Kafka"]]]); // the closed one is left out
    expect(sent.jobs[0]!.postedAt).toBe("2026-12-20T00:00:00.000Z");
    expect(sent.limits).toEqual({ jobs: 3, tokens: 60000, minutes: 60 });
    expect(sent.llm).toEqual({ provider: "claude", baseUrl: "https://api.anthropic.com", model: "claude-opus-5-6", apiKey: "made-up-key", contextTokens: null });
    expect($("nana-help").hidden).toBe(true);
  });

  it("never sends the resume or the key to this site's own server", async () => {
    await press();
    for (const call of calls.filter((call) => !call.url.startsWith("http://127.0.0.1:"))) {
      expect(call.body).not.toContain("made-up-key");
      expect(call.body).not.toContain("asha@example.com");
    }
  });

  it("does not start with limits that make no sense", async () => {
    $<HTMLInputElement>("auto-jobs").value = "0";
    await press();
    expect(status()).toContain("Check the limits");
    expect(calls.some((call) => call.url === NANA)).toBe(false);
    $<HTMLInputElement>("auto-jobs").value = "5";
  });

  it("shows the run that is already working instead of starting a second one", async () => {
    nana.start = () => json({ message: "Nana is already working on a run.", runId: run().id }, 409);
    nana.read = () => run({ tokensUsed: 1200 });
    await press();
    expect(status()).toContain("earlier run");
    expect($("auto-stop").hidden).toBe(false);
  });

  it("shows each job as text, who the forms are filled as, and stops on request", async () => {
    const jobs = [
      runJob({ title: "<img src=x onerror=alert(1)>", url: "javascript:alert(1)", state: "prepared", applicationStatus: "needs_input", openQuestions: 2, fitScore: 85 }),
      runJob({ position: 2, state: "skipped", reason: "The AI scored the fit 30 of 100." }),
    ];
    nana.start = () => json(run({ jobs, tokensUsed: 2500, applicant: { name: "Asha Rao", email: "asha@example.com", phone: null, tailored: true } }), 201);
    await press();
    expect($("auto-jobs-list").querySelector("img")).toBeNull();
    expect([...$("auto-jobs-list").querySelectorAll("a")].map((link) => link.getAttribute("href"))).toEqual(["https://example.com/1"]); // the javascript: link was dropped
    expect($("auto-jobs-list").textContent).toContain("2 questions need your answers");
    expect($("auto-jobs-list").textContent).toContain("30 of 100");
    expect($("auto-applicant").textContent).toContain("Asha Rao, asha@example.com");
    expect(status()).toContain("2,500 of 60,000 AI tokens used");
    expect($("auto-nana").hidden).toBe(false);
    $("auto-stop").click();
    await flush();
    expect(calls.at(-1)).toMatchObject({ url: `${NANA}/${run().id}/stop`, method: "POST" });
    expect(status()).toContain("Stopped");
    expect($("auto-stop").hidden).toBe(true);
  });

  it("passes on Nana's own words when it refuses", async () => {
    nana.start = () => json({ message: "Invalid request", issues: [{ path: "resume.text", message: "the resume text is too short" }] }, 400);
    await press();
    expect(status()).toContain("the resume text is too short");
  });
});

describe("what a job's state is called", () => {
  it("says submitted only when the visitor marked it so", () => {
    const texts = ["filling", "needs_input", "ready_to_submit", "manual_required", "ready_to_apply"].map((value) => jobState(runJob({ state: "prepared", applicationStatus: value })).text);
    for (const text of texts) expect(text).not.toMatch(/submitted|applied/i);
    expect(jobState(runJob({ state: "prepared", applicationStatus: "submitted" })).text).toBe("You marked this as submitted");
  });
  it("keeps watching while a form is being filled, and not after a stop", () => {
    const filling = [runJob({ state: "prepared", applicationStatus: "filling" })];
    expect([stillMoving(run()), stillMoving(run({ status: "done", jobs: filling })), stillMoving(run({ status: "stopped", jobs: filling })), stillMoving(run({ status: "done" }))]).toEqual([true, true, false, false]);
  });
});
