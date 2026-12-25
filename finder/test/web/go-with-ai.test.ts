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
  score: 80, breakdown: { skills: 1, title: 1, seniority: 1, recency: 1, work: 1 }, matchedSkills: ["Apex"], missingSkills: ["Kafka"], scopeReason: "Remote",
  job: { id, source: "greenhouse", url: `https://job-boards.greenhouse.io/acme/jobs/${id}`, applyUrl: `https://job-boards.greenhouse.io/acme/jobs/${id}`, title, company: "Acme",
    location: "Remote", postedAt: Date.UTC(2026, 11, 20), excerpt: "Short text.", sourceCredit: { label: "Greenhouse", url: "https://example.com" } },
});
const OPEN = match("a".repeat(32), "Apex Developer");
const CLOSED = match("b".repeat(32), "LWC Developer");

const runJob = (part: Partial<RunJob> = {}): RunJob => ({ runId: "7b0f8a52-1c1e-4f3e-9a51-0c3f5d2e8b11", ats: null, questions: [], email: null, emailNote: null, position: 1, title: "Apex Developer", company: "Acme", url: "https://example.com/1", state: "waiting", reason: null, fitScore: null, applicationStatus: null, openQuestions: 0, ...part });
const run = (part: Partial<Run> = {}): Run => ({
  id: "7b0f8a52-1c1e-4f3e-9a51-0c3f5d2e8b11", status: "running", message: null, applicant: null, limits: { jobs: 5, tokens: 150000, deadlineAt: "" }, tokensUsed: 0, tokensEstimated: false, jobs: [runJob()], ...part,
});

let nana: { on: boolean; start: () => Response; read: () => Run; tell: () => Response; earlier: RunJob[] };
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
      if (url === `${NANA}/latest`) return json({ run: null });
      if (url === `${NANA}/applications`) return json({ jobs: nana.earlier });
      if (/\/jobs\/\d+\/(resume|email\/file)$/.test(url)) return new Response("%PDF", { headers: { "Content-Disposition": 'attachment; filename="asha.pdf"' } });
      if (/\/jobs\/\d+\//.test(url)) return nana.tell();
      return json(url.endsWith("/stop") ? run({ status: "stopped", message: "You stopped the run." }) : nana.read());
    }
    if (url === "/api/search") return json({ matches: [OPEN, CLOSED], candidates: 2, repeats: 0, sources: [] });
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
  nana = { on: true, start: () => json(run(), 201), read: () => run({ status: "done", message: "Checked every job." }), tell: () => json(run({ status: "done" })), earlier: [] };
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
    expect(sent.limits).toEqual({ jobs: 3, tokens: 150000, minutes: 60 });
    expect(sent.jobs[0]).toMatchObject({ matchScore: 80, wording: { Apex: ["Apex"] } }); // as the resume writes it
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

  it("does not hand over jobs that hardly match", async () => {
    const [open, closed] = [OPEN.score, CLOSED.score];
    OPEN.score = CLOSED.score = 20;
    await press();
    expect(status()).toContain("None of the 2 jobs found is a good match");
    expect(calls.some((call) => call.url === NANA)).toBe(false);
    [OPEN.score, CLOSED.score] = [open, closed];
  });

  it("does not spend AI on a job in another line of work, however many skills it names", async () => {
    OPEN.breakdown.work = CLOSED.breakdown.work = 0.35;
    await press();
    expect(status()).toContain("None of the 2 jobs found is a good match");
    expect(calls.some((call) => call.url === NANA)).toBe(false);
    OPEN.breakdown.work = CLOSED.breakdown.work = 1;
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
      runJob({ title: "<img src=x onerror=alert(1)>", url: "javascript:alert(1)", state: "prepared", applicationStatus: "ready_to_submit", openQuestions: 0, fitScore: 85 }),
      runJob({ position: 2, state: "skipped", reason: "The AI scored the fit 30 of 100." }),
    ];
    nana.start = () => json(run({ jobs, tokensUsed: 2500, applicant: { name: "Asha Rao", email: "asha@example.com", phone: null, tailored: true } }), 201);
    await press();
    expect($("auto-jobs-list").querySelector("img")).toBeNull();
    expect([...$("auto-jobs-list").querySelectorAll("a")].map((link) => link.getAttribute("href"))).toEqual(["https://example.com/1"]); // the javascript: link was dropped
    expect($("auto-jobs-list").textContent).toContain("Check it in Nana's browser window, then press Submit there");
    expect($("auto-jobs-list").textContent).toContain("30 of 100");
    expect($("auto-applicant").textContent).toContain("Asha Rao, asha@example.com");
    expect(status()).toContain("2,500 of 150,000 AI tokens used");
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

describe("what Nana asks and prepares for each job", () => {
  const list = () => $("auto-jobs-list");
  const field = <T extends HTMLElement>(name: string) => list().querySelector<T>(`[name$=":${name}"]`)!;
  const click = async (text: string) => {
    [...list().querySelectorAll("button")].find((button) => button.textContent === text)!.click();
    await flush();
  };
  const show = async (job: Partial<RunJob>, part: Partial<Run> = {}) => {
    nana.start = () => json(run({ status: "done", jobs: [runJob(job)], ...part }), 201);
    await press();
    calls = [];
  };
  const told = (what: string) => JSON.parse(calls.find((call) => call.url.endsWith(`/jobs/1/${what}`))!.body);

  const asking: Partial<RunJob> = { state: "asking", ats: { before: 60, score: 71, missing: ["Kafka", "Go"], ask: ["Kafka", "Go"] } };

  it("asks about skills the resume does not show, and sends the AI settings along again", async () => {
    await show(asking);
    expect(list().textContent).toContain("71 of 100. It was 60 before. Not on your resume: Kafka, Go.");
    expect(status()).toContain("1 waiting for your answers");
    field<HTMLSelectElement>("skill0").value = "yes";
    await click("Save and refine the resume");
    expect(calls).toEqual([]); // Go has no answer yet
    expect(list().querySelector("[role=alert]")!.textContent).toContain("Choose yes or no for Go");
    field<HTMLSelectElement>("skill1").value = "no";
    field<HTMLInputElement>("detail0").value = "Streams at Acme";
    $<HTMLInputElement>("auto-hunter").value = "made-up-hunter-key";
    await click("Save and refine the resume");
    expect(told("skills")).toMatchObject({
      answers: [{ skill: "Kafka", has: true, detail: "Streams at Acme" }, { skill: "Go", has: false, detail: null }],
      llm: { provider: "claude", apiKey: "made-up-key" }, hunterKey: "made-up-hunter-key",
    });
    $<HTMLInputElement>("auto-hunter").value = "";
  });

  it("does not wipe half-typed answers when there is news from Nana", async () => {
    await show(asking);
    const detail = field<HTMLInputElement>("detail0");
    detail.value = "Streams at";
    detail.dispatchEvent(new Event("input", { bubbles: true }));
    nana.start = () => json(run({ status: "done", jobs: [runJob({ ...asking, reason: "Something new." })] }), 201);
    await press();
    expect(list().textContent).toContain("Something new.");
    expect(field<HTMLInputElement>("detail0").value).toBe("Streams at");
  });

  it("shows the form's questions with suggestions, and sends only what was confirmed", async () => {
    const question = { required: true, sensitive: false, companyOnly: false, suggestion: null, reason: "New question.", options: [], kind: "text" };
    await show({
      state: "prepared", applicationStatus: "needs_input", openQuestions: 2,
      questions: [
        { ...question, id: "q1", text: "Notice period?", suggestion: "30 days", sensitive: true },
        { ...question, id: "q2", text: "Visa needed?", kind: "select", options: ["Yes", "No"] },
        { ...question, id: "q3", text: "Why Acme?", kind: "textarea", companyOnly: true, required: false },
      ],
    });
    expect(field<HTMLInputElement>("answer0").value).toBe("30 days");
    await click("Confirm and fill the form");
    expect(list().querySelector("[role=alert]")!.textContent).toContain('answer "Visa needed?"');
    field<HTMLSelectElement>("answer1").value = "No";
    field<HTMLInputElement>("keep1").checked = false;
    await click("Confirm and fill the form");
    expect(told("answers")).toEqual({ answers: [{ askId: "q1", answer: "30 days", remember: "global" }, { askId: "q2", answer: "No", remember: "no" }] });
  });

  const email = { to: "", subject: "Application: Apex", body: "Hello,\nI build Apex.", status: "draft" as const, verified: false, evidence: null };

  it("shows the email to check, says when there is no address, and never sends it", async () => {
    await show({ state: "prepared", applicationStatus: "ready_to_submit", email });
    expect(list().textContent).toContain("written, but it needs an address");
    expect(list().querySelector<HTMLAnchorElement>('a[href*="linkedin.com"]')!.href).toContain("Acme%20recruiter");
    field<HTMLInputElement>("to").value = "priya@acme.com";
    const opened = vi.spyOn(window, "open").mockReturnValue(null);
    await click("Open in Gmail");
    expect(opened.mock.calls[0]![0]).toBe("https://mail.google.com/mail/?view=cm&fs=1&to=priya%40acme.com&su=Application%3A%20Apex&body=Hello%2C%0AI%20build%20Apex.");
    expect(told("email")).toEqual({ to: "priya@acme.com", subject: "Application: Apex", body: "Hello,\nI build Apex." });
    expect(calls.some((call) => call.url.endsWith("/jobs/1/resume"))).toBe(true); // to attach by hand
    expect(calls.some((call) => call.url.endsWith("/email/sent"))).toBe(false);
  });

  it("warns about an address outside the company's domain, and passes on why Nana said no", async () => {
    await show({ state: "prepared", applicationStatus: "ready_to_submit", email: { ...email, to: "hr.acme@gmail.com", evidence: "Send your CV to hr.acme@gmail.com" } });
    expect(list().querySelector(".warn")!.textContent).toContain("not on the company's own domain");
    nana.tell = () => json({ message: "You already sent 10 emails today. Send this one tomorrow." }, 409);
    await click("I sent it");
    expect(list().querySelector("[role=alert]")!.textContent).toContain("10 emails today");
  });

  it("keeps earlier applications in a list of their own", async () => {
    nana.earlier = [runJob({ runId: "11111111-1c1e-4f3e-9a51-0c3f5d2e8b11", title: "Older job", state: "prepared", applicationStatus: "submitted" })];
    await show({ state: "waiting" });
    expect($("auto-earlier").hidden).toBe(false);
    expect($("auto-earlier-list").textContent).toContain("Older job");
    expect($("auto-earlier-list").textContent).toContain("You marked this as submitted");
  });
});

describe("what a job's state is called", () => {
  it("says submitted only when the visitor marked it so", () => {
    const texts = ["filling", "needs_input", "ready_to_submit", "manual_required", "ready_to_apply"].map((value) => jobState(runJob({ state: "prepared", applicationStatus: value })).text);
    for (const text of texts) expect(text).not.toMatch(/submitted|applied/i);
    expect(jobState(runJob({ state: "prepared", applicationStatus: "submitted" })).text).toBe("You marked this as submitted");
  });
  it("keeps watching while a form is being filled", () => {
    const filling = [runJob({ state: "prepared", applicationStatus: "filling" })];
    expect([stillMoving(run()), stillMoving(run({ status: "done", jobs: filling })), stillMoving(run({ status: "stopped", jobs: filling })), stillMoving(run({ status: "done" }))]).toEqual([true, true, true, false]);
  });
});
