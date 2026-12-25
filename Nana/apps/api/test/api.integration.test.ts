/**
 * The real API on a random port against a throwaway database.
 * Set NANA_TEST_DATABASE_URL (never your real Nana database: the schema is wiped first).
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { INestApplication } from "@nestjs/common";
import pg from "pg";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { DiscoveryService } from "../src/discovery/discovery.service.js";

const DATABASE_URL = process.env.NANA_TEST_DATABASE_URL ?? "";
const MIGRATE_SCRIPT = fileURLToPath(new URL("../../scripts/migrate.mjs", import.meta.url));

// The API answers with JSON whose shape differs per route; the tests check the fields they care about.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

describe("API against a real database", { skip: DATABASE_URL ? false : "NANA_TEST_DATABASE_URL is not set" }, () => {
  let app: INestApplication;
  let baseUrl: string;
  let db: pg.Client;
  const folder = mkdtempSync(path.join(tmpdir(), "nana-api-"));
  const runLlmPath = path.join(folder, "run-llm.json");
  const siteResumeDir = path.join(folder, "site");

  before(async () => {
    db = new pg.Client({ connectionString: DATABASE_URL });
    await db.connect();
    await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
    execFileSync(process.execPath, [MIGRATE_SCRIPT], { env: { ...process.env, DATABASE_URL }, stdio: "pipe" });

    app = await createApp({ ...loadConfig({ DATABASE_URL }), schedulerEnabled: false, runLlmPath, siteResumeDir, outputDir: folder }, false);
    await app.listen(0, "127.0.0.1"); // port 0: the OS picks a free port
    baseUrl = `${await app.getUrl()}/api`;
  });

  after(async () => {
    await app?.close();
    await db?.end();
    rmSync(folder, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await db.query("TRUNCATE confirmed_skills, auto_run_jobs, auto_runs, tasks, fill_runs, question_asks, answers, outreach_emails, contacts, resume_versions, application_events, applications, job_matches, jobs, companies, source_state CASCADE");
  });

  async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: Json }> {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }

  async function addJob(title: string, keywordScore: number, opts: { filteredOut?: string; postedHoursAgo?: number } = {}) {
    const url = `https://example.com/jobs/${encodeURIComponent(title)}`;
    const { rows } = await db.query(
      `INSERT INTO jobs (company_name, source, canonical_url, url_hash, dedupe_key, title, filtered_out, posted_at, raw)
       VALUES ('Acme', 'test', $1, md5($1), md5($1), $2, $3, now() - make_interval(hours => $4), '{}')
       RETURNING id`,
      [url, title, opts.filteredOut ?? null, opts.postedHoursAgo ?? 0],
    );
    const id: string = rows[0].id;
    await db.query(
      "INSERT INTO job_matches (job_id, profile_version, scorer, score, result) VALUES ($1, 1, 'keyword-v1', $2, '{}')",
      [id, keywordScore],
    );
    return id;
  }

  const titles = (body: Json): string[] => body.jobs.map((job: Json) => job.title);

  it("reports a healthy, migrated database", async () => {
    const { status, body } = await call("GET", "/health");
    assert.equal(status, 200);
    assert.equal(body.ok, true);
    assert.deepEqual(body.migrations.map((m: Json) => m.name), ["0001_init.sql", "0002_resume_versions.sql", "0003_backfill_tailoring.sql", "0004_outreach.sql", "0005_answer_memory.sql", "0006_auto_runs.sql", "0007_go_with_ai_refine.sql"]);
    assert.deepEqual(body.queue, { queued: 0, running: 0, done: 0, dead: 0 });
  });

  it("lists jobs waiting for review, best score first, without the filtered ones", async () => {
    await addJob("Apex Developer", 50);
    await addJob("Salesforce Developer", 88);
    await addJob("Senior Salesforce Developer", 95, { filteredOut: "title: 'Senior'" });
    assert.deepEqual(titles((await call("GET", "/jobs")).body), ["Salesforce Developer", "Apex Developer"]);
    assert.deepEqual(titles((await call("GET", "/jobs?view=filtered")).body), ["Senior Salesforce Developer"]);
  });

  it("ranks by the LLM score when there is one", async () => {
    const id = await addJob("Salesforce Developer", 88);
    await addJob("Apex Developer", 50);
    await db.query(
      "INSERT INTO job_matches (job_id, profile_version, scorer, score, result) VALUES ($1, 1, 'llm:test', 30, '{}')",
      [id],
    );
    const { body } = await call("GET", "/jobs");
    assert.deepEqual(titles(body), ["Apex Developer", "Salesforce Developer"]);
    assert.deepEqual([body.jobs[1].keywordScore, body.jobs[1].llmScore, body.jobs[1].score], [88, 30, 30]);
  });

  it("filters by minimum score and by how recently the job was posted", async () => {
    await addJob("Fresh", 60, { postedHoursAgo: 0 });
    await addJob("Old", 70, { postedHoursAgo: 30 });
    await addJob("Weak", 10);
    assert.deepEqual(titles((await call("GET", "/jobs?minScore=50&postedWithinHours=24")).body), ["Fresh"]);
  });

  it("reports the total before the limit, so a cut-off list can say so", async () => {
    await addJob("A", 90);
    await addJob("B", 80);
    await addJob("C", 70);
    const page = (await call("GET", "/jobs?limit=2")).body;
    assert.deepEqual([page.count, page.total, titles(page)], [2, 3, ["A", "B"]]);
    assert.equal(page.jobs[0].total, undefined); // the window column stays out of each job
    assert.deepEqual([(await call("GET", "/jobs?minScore=95")).body.total], [0]);
  });

  it("rejects bad query values with a 400 that names each problem", async () => {
    const { status, body } = await call("GET", "/jobs?view=everything&limit=500");
    assert.equal(status, 400);
    assert.deepEqual(body.issues.map((issue: Json) => issue.path).sort(), ["limit", "view"]);
  });

  it("approves a job once, records who did it, and moves it out of the review list", async () => {
    const id = await addJob("Salesforce Developer", 88);
    const first = await call("POST", `/jobs/${id}/decision`, { decision: "approve", notes: "Good CPQ match" });
    assert.equal(first.status, 200);
    assert.deepEqual(first.body, { jobId: id, status: "approved", previousStatus: "pending_review", changed: true });

    const doubleClick = await call("POST", `/jobs/${id}/decision`, { decision: "approve" });
    assert.equal(doubleClick.status, 200);
    assert.equal(doubleClick.body.changed, false);

    assert.equal((await call("GET", "/jobs")).body.count, 0);
    assert.equal((await call("GET", "/jobs?view=approved")).body.count, 1);
    const detail = (await call("GET", `/jobs/${id}`)).body;
    assert.equal(detail.notes, "Good CPQ match");
    assert.deepEqual(
      detail.events.map((event: Json) => [event.from, event.to, event.actor]),
      [["pending_review", "approved", "user"]],
    );
  });

  it("approving queues resume tailoring once; a double click adds nothing", async () => {
    const id = await addJob("Salesforce Developer", 88);
    await call("POST", `/jobs/${id}/decision`, { decision: "approve" });
    await call("POST", `/jobs/${id}/decision`, { decision: "approve" });
    const { rows } = await db.query("SELECT type, payload FROM tasks");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].type, "tailor.resume");
    const { rows: apps } = await db.query("SELECT id FROM applications");
    assert.deepEqual(rows[0].payload, { application_id: apps[0].id });
  });

  it("approves a validated resume draft, refuses a failed one, and regenerates on request", async () => {
    const id = await addJob("Salesforce Developer", 88);
    await call("POST", `/jobs/${id}/decision`, { decision: "approve" });
    const appId = (await db.query("SELECT id FROM applications WHERE job_id = $1", [id])).rows[0].id;
    assert.equal((await call("POST", `/jobs/${id}/resume/approve`)).status, 409); // nothing to review yet

    await db.query("UPDATE applications SET status = 'resume_review' WHERE id = $1", [appId]);
    await db.query(
      `INSERT INTO resume_versions (application_id, version, status, content, report)
       VALUES ($1, 1, 'failed', NULL, '{"ok": false, "problems": ["bullet j1g1b1 has number(s) [\\"99\\"]"]}')`,
      [appId],
    );
    const refused = await call("POST", `/jobs/${id}/resume/approve`);
    assert.equal(refused.status, 409);
    assert.match(refused.body.message, /failed the truth checks/);

    const regenerated = await call("POST", `/jobs/${id}/resume/regenerate`);
    assert.deepEqual(regenerated.body, { jobId: id, status: "tailoring" });
    assert.equal((await db.query("SELECT count(*)::int AS n FROM tasks WHERE type = 'tailor.resume'")).rows[0].n, 2);

    await db.query("UPDATE applications SET status = 'resume_review' WHERE id = $1", [appId]);
    await db.query(
      `INSERT INTO resume_versions (application_id, version, status, content, report)
       VALUES ($1, 2, 'draft', '{"summary": "ok"}', '{"ok": true, "problems": []}')`,
      [appId],
    );
    const approved = await call("POST", `/jobs/${id}/resume/approve`);
    assert.deepEqual(approved.body, { jobId: id, status: "ready_to_apply", version: 2 });
    const detail = (await call("GET", `/jobs/${id}`)).body;
    assert.deepEqual([detail.status, detail.resume.version, detail.resume.status], ["ready_to_apply", 2, "approved"]);
  });

  it("serves a resume PDF only from the output folder", async () => {
    const id = await addJob("Salesforce Developer", 88);
    await call("POST", `/jobs/${id}/decision`, { decision: "approve" });
    assert.equal((await call("GET", `/jobs/${id}/resume/pdf`)).status, 404); // no PDF yet
    const appId = (await db.query("SELECT id FROM applications WHERE job_id = $1", [id])).rows[0].id;
    await db.query(
      `INSERT INTO resume_versions (application_id, version, status, content, pdf_path)
       VALUES ($1, 1, 'draft', '{}', 'C:/Windows/win.ini')`,
      [appId],
    );
    const outside = await call("GET", `/jobs/${id}/resume/pdf`);
    assert.equal(outside.status, 404);
    assert.match(outside.body.message, /outside Nana's output folder/);
  });

  it("tracks outreach you send yourself: daily cap, 30-day rule, skip", async () => {
    const draft = async (to: string) =>
      (await db.query(
        `INSERT INTO outreach_emails (to_email, subject, body, job_ids, domain_verified)
         VALUES ($1, 'Application', 'Hello', '{}', true) RETURNING id`, [to])).rows[0].id as string;

    const first = await draft("jobs@acme.com");
    assert.deepEqual((await call("POST", `/outreach/${first}/sent`)).body, { id: first, status: "sent" });
    assert.equal((await call("POST", `/outreach/${first}/sent`)).status, 409); // already sent

    const again = await draft("JOBS@acme.com"); // same address, any case
    const blocked = await call("POST", `/outreach/${again}/sent`);
    assert.equal(blocked.status, 409);
    assert.match(blocked.body.message, /last 30 days/);
    assert.deepEqual((await call("POST", `/outreach/${again}/skip`)).body, { id: again, status: "skipped" });

    await db.query(
      `INSERT INTO outreach_emails (to_email, subject, body, job_ids, domain_verified, status, sent_at)
       SELECT 'hr' || g || '@corp.com', 's', 'b', '{}', true, 'sent', now() FROM generate_series(1, 9) g`,
    );
    const eleventh = await draft("talent@new.com");
    const capped = await call("POST", `/outreach/${eleventh}/sent`);
    assert.equal(capped.status, 409);
    assert.match(capped.body.message, /10 emails today/);

    const overview = (await call("GET", "/outreach")).body;
    assert.deepEqual([overview.dailyLimit, overview.sentToday, overview.drafts.length], [10, 10, 1]);
  });

  it("fills only Greenhouse, Lever and Ashby forms, and takes the form address you paste", async () => {
    const id = await addJob("Salesforce Developer", 88); // its own link is an example.com page
    await call("POST", `/jobs/${id}/decision`, { decision: "approve" });
    assert.equal((await call("POST", `/jobs/${id}/fill`, {})).status, 409); // no approved resume yet
    await db.query("UPDATE applications SET status = 'ready_to_apply' WHERE job_id = $1", [id]);

    const unsupported = await call("POST", `/jobs/${id}/fill`, {});
    assert.equal(unsupported.status, 400);
    assert.match(unsupported.body.message, /Greenhouse, Lever and Ashby/);
    assert.equal((await call("POST", `/jobs/${id}/fill`, { applyUrl: "javascript:alert(1)" })).status, 400);
    assert.equal((await call("GET", `/jobs/${id}`)).body.fillable, false);

    const form = "https://job-boards.greenhouse.io/acme/jobs/123";
    assert.deepEqual((await call("POST", `/jobs/${id}/fill`, { applyUrl: form })).body, { jobId: id, status: "filling" });
    const { rows } = await db.query("SELECT type, max_attempts FROM tasks WHERE type = 'apply.fill'");
    assert.deepEqual(rows, [{ type: "apply.fill", max_attempts: 2 }]);
    const detail = (await call("GET", `/jobs/${id}`)).body;
    assert.deepEqual([detail.formUrl, detail.fillable, detail.status], [form, true, "filling"]);
    assert.equal((await call("POST", `/jobs/${id}/fill`, {})).status, 409); // already filling
  });

  it("saves your answers to answer memory and resumes filling once nothing required is open", async () => {
    const id = await addJob("Salesforce Developer", 88);
    await call("POST", `/jobs/${id}/decision`, { decision: "approve" });
    const appId = (await db.query("SELECT id FROM applications WHERE job_id = $1", [id])).rows[0].id;
    await db.query("UPDATE applications SET status = 'needs_input' WHERE id = $1", [appId]);
    const ask = async (text: string, options: string[], scope: string, expires: number | null) =>
      (await db.query(
        `INSERT INTO question_asks (application_id, question_text, question_hash, kind, options, required, sensitivity,
                                    suggested_scope, company_key, expires_days, reason)
         VALUES ($1, $2, md5($2), $3, $4, true, 'high', $5, 'acme', $6, 'New question.') RETURNING id`,
        [appId, text, options.length ? "select" : "text", JSON.stringify(options), scope, expires])).rows[0].id as string;
    const visa = await ask("Do you need visa sponsorship?", ["Yes", "No"], "global", null);
    const why = await ask("Why Acme?", [], "company", null);

    const wrong = await call("POST", `/jobs/${id}/answers`, { answers: [{ askId: visa, answer: "Maybe", remember: "global" }] });
    assert.equal(wrong.status, 400);
    assert.match(wrong.body.message, /not one of the options/);

    const first = await call("POST", `/jobs/${id}/answers`, { answers: [{ askId: visa, answer: "No", remember: "global" }] });
    assert.deepEqual(first.body, { jobId: id, status: "needs_input", open: 1 });
    const second = await call("POST", `/jobs/${id}/answers`, { answers: [{ askId: why, answer: "Your Salesforce work.", remember: "company" }] });
    assert.deepEqual(second.body, { jobId: id, status: "filling", open: 0 });
    assert.equal((await db.query("SELECT count(*)::int AS n FROM tasks WHERE type = 'apply.fill'")).rows[0].n, 1);

    const memory = (await call("GET", "/answers")).body;
    assert.deepEqual(memory.map((a: Json) => [a.questionText, a.answer, a.scopeCompany]),
      [["Do you need visa sponsorship?", "No", null], ["Why Acme?", "Your Salesforce work.", "acme"]]);
    assert.equal((await call("PATCH", `/answers/${memory[0].id}`, { answer: "Yes" })).body.answer, "Yes");
    assert.equal((await call("DELETE", `/answers/${memory[1].id}`)).body.deleted, true);
    assert.equal((await call("GET", "/answers")).body.length, 1);
    assert.equal((await call("POST", `/jobs/${id}/answers`, { answers: [{ askId: why, answer: "x", remember: "no" }] })).status, 409);
  });

  it("records that you submitted, from the filled form or after applying yourself", async () => {
    const id = await addJob("Salesforce Developer", 88);
    await call("POST", `/jobs/${id}/decision`, { decision: "approve" });
    assert.equal((await call("POST", `/jobs/${id}/submitted`)).status, 409); // nothing to submit yet
    await db.query("UPDATE applications SET status = 'ready_to_submit' WHERE job_id = $1", [id]);
    assert.deepEqual((await call("POST", `/jobs/${id}/submitted`)).body, { jobId: id, status: "submitted" });
    assert.deepEqual((await call("POST", `/jobs/${id}/submitted`)).body, { jobId: id, status: "submitted" }); // double click
    assert.equal((await call("GET", `/jobs/${id}/fill/screenshot`)).status, 404);
  });

  it("lets you change your mind until work starts, then answers 409", async () => {
    const id = await addJob("Salesforce Developer", 88);
    await call("POST", `/jobs/${id}/decision`, { decision: "approve" });
    assert.equal((await call("POST", `/jobs/${id}/decision`, { decision: "reject" })).status, 200);

    await db.query("UPDATE applications SET status = 'submitted' WHERE job_id = $1", [id]);
    const late = await call("POST", `/jobs/${id}/decision`, { decision: "reject" });
    assert.equal(late.status, 409);
    assert.match(late.body.message, /from submitted to rejected/);
  });

  it("keeps earlier notes when a later decision sends blank notes", async () => {
    const id = await addJob("Salesforce Developer", 88);
    await call("POST", `/jobs/${id}/decision`, { decision: "approve", notes: "Ask about CPQ work" });
    await call("POST", `/jobs/${id}/decision`, { decision: "reject", notes: "   " });
    const detail = (await call("GET", `/jobs/${id}`)).body;
    assert.equal(detail.status, "rejected");
    assert.equal(detail.notes, "Ask about CPQ work");
    assert.equal(detail.events[1].detail, null);
  });

  it("answers 404 for an unknown job and 400 for a malformed id or body", async () => {
    const unknown = await call("POST", "/jobs/7b0f8a52-1c1e-4f3e-9a51-0c3f5d2e8b11/decision", { decision: "approve" });
    assert.equal(unknown.status, 404);
    assert.equal((await call("POST", "/jobs/not-a-uuid/decision", { decision: "approve" })).status, 400);
    const id = await addJob("Salesforce Developer", 88);
    assert.equal((await call("POST", `/jobs/${id}/decision`, { decision: "maybe" })).status, 400);
  });

  it("queues each source once per run request and says when one is already waiting", async () => {
    const first = await call("POST", "/discovery/run", {});
    assert.equal(first.status, 202);
    assert.ok(first.body.results.every((result: Json) => result.queued));
    assert.deepEqual(first.body.results.map((result: Json) => result.type).sort(), [
      "discover.himalayas",
      "discover.himalayas_search",
      "discover.remoteok",
      "discover.remotive",
      "discover.wwr",
    ]); // no companies are watched yet, so discover.ats adds nothing

    const again = await call("POST", "/discovery/run", { sources: ["discover.remoteok"] });
    assert.deepEqual(again.body.results, [{ type: "discover.remoteok", queued: false, reason: "already queued" }]);
    assert.equal((await call("POST", "/discovery/run", { sources: ["discover.naukri"] })).status, 400);
  });

  it("schedules each source once per window and never piles up copies while the worker is off", async () => {
    const discovery = app.get(DiscoveryService);
    await db.query("INSERT INTO companies (name, ats_type, ats_slug) VALUES ('Vercel', 'greenhouse', 'vercel')");

    assert.equal(await discovery.enqueueDue(new Date("2026-11-06T10:05:00Z")), 6); // 5 feeds + 1 company board
    assert.equal(await discovery.enqueueDue(new Date("2026-11-06T10:06:00Z")), 0); // same windows
    assert.equal(await discovery.enqueueDue(new Date("2026-11-06T10:35:00Z")), 0); // Himalayas' next window, but its last task still waits

    await db.query("UPDATE tasks SET status = 'done'"); // the worker caught up
    assert.equal(await discovery.enqueueDue(new Date("2026-11-06T10:36:00Z")), 1); // only the 30-minute Himalayas window is new
  });

  const runBody = {
    resume: { name: "asha.pdf", text: "Asha Rao\nasha@example.com\n".repeat(5), pdfBase64: Buffer.from("%PDF-1.4 made up").toString("base64") },
    profile: { headline: "Salesforce Developer", targetRoles: ["Salesforce Developer"], skills: ["Apex"], totalYears: 2 },
    jobs: [
      { title: "Apex Developer", company: "Acme", url: "https://remoteok.com/1", applyUrl: "https://remoteok.com/1", description: "Apex" },
      { title: "LWC Developer", company: "Beta", url: "https://jobs.lever.co/beta/1", applyUrl: "https://jobs.lever.co/beta/1", description: "LWC" },
    ],
    limits: { jobs: 2, tokens: 60000, minutes: 60 },
    llm: { provider: "claude", baseUrl: "https://api.anthropic.com", model: "claude-opus-5-6", apiKey: "made-up-key" },
  };

  it("starts a Go with AI run: jobs in order, one task, and the key only in its file", async () => {
    const { status, body } = await call("POST", "/runs", runBody);
    assert.equal(status, 201);
    assert.deepEqual([body.status, body.tokensUsed, body.limits.jobs], ["running", 0, 2]);
    assert.deepEqual(body.jobs.map((job: Json) => [job.position, job.title, job.state]), [[1, "LWC Developer", "waiting"], [2, "Apex Developer", "waiting"]]);

    const tasks = await db.query("SELECT type, payload FROM tasks");
    assert.deepEqual(tasks.rows, [{ type: "auto.start", payload: { run_id: body.id } }]);
    assert.equal(JSON.parse(readFileSync(runLlmPath, "utf8")).apiKey, "made-up-key");
    assert.deepEqual(readdirSync(siteResumeDir).map((name) => path.extname(name)).sort(), [".pdf", ".txt"]);
    const stored = await db.query("SELECT (SELECT json_agg(r) FROM auto_runs r)::text || (SELECT json_agg(j) FROM auto_run_jobs j)::text || (SELECT json_agg(t) FROM tasks t)::text AS everything");
    assert.ok(!stored.rows[0].everything.includes("made-up-key"), "the key must never reach the database");
    assert.ok(!JSON.stringify(body).includes("made-up-key"), "the key must never be sent back");
  });

  it("works on one run at a time, and leaves the running one's settings alone", async () => {
    const first = await call("POST", "/runs", runBody);
    const second = await call("POST", "/runs", { ...runBody, llm: { ...runBody.llm, apiKey: "another-key" } });
    assert.deepEqual([second.status, second.body.runId], [409, first.body.id]);
    assert.equal(JSON.parse(readFileSync(runLlmPath, "utf8")).apiKey, "made-up-key");
  });

  it("stops a run, forgets the key, and can start the next one", async () => {
    const { body } = await call("POST", "/runs", runBody);
    const stopped = await call("POST", `/runs/${body.id}/stop`);
    assert.equal(stopped.body.status, "stopped");
    assert.ok(stopped.body.jobs.every((job: Json) => job.state === "skipped"));
    assert.equal(existsSync(runLlmPath), false);
    assert.equal((await call("GET", `/runs/${body.id}`)).body.message, "You stopped the run.");
    assert.equal((await call("POST", "/runs", runBody)).status, 201);
    assert.equal((await call("POST", "/runs/7b0f8a52-1c1e-4f3e-9a51-0c3f5d2e8b11/stop")).status, 404);
  });

  /** A run whose first job waits for answers and whose second one is prepared, as the worker leaves it. */
  async function workedRun() {
    const { body } = await call("POST", "/runs", runBody);
    const run: string = body.id;
    await db.query("UPDATE auto_runs SET status = 'done', finished_at = now(), tokens_used = 59000, applicant = $2 WHERE id = $1", [run, { name: "Asha Rao", email: "Asha@example.com" }]);
    rmSync(runLlmPath);
    await db.query("DELETE FROM tasks");
    await db.query("UPDATE auto_run_jobs SET state = 'asking', ats = $2 WHERE run_id = $1 AND position = 1", [run, { before: 60, score: 71.0, missing: ["Kafka", "Go"], ask: [{ skill: "Kafka", key: "kafka" }, { skill: "Go", key: "go" }] }]);
    const jobId = await addJob("Apex Developer", 88);
    const app = (await db.query("INSERT INTO applications (job_id, status, auto_run_id) VALUES ($1, 'needs_input', $2) RETURNING id", [jobId, run])).rows[0].id as string;
    await db.query("UPDATE auto_run_jobs SET state = 'prepared', application_id = $2, ats = '{\"score\": 99, \"before\": 80, \"missing\": []}' WHERE run_id = $1 AND position = 2", [run, app]);
    const pdf = path.join(folder, "asha-rao.pdf");
    writeFileSync(pdf, "%PDF-1.4 tailored");
    await db.query("INSERT INTO resume_versions (application_id, version, status, content, pdf_path) VALUES ($1, 1, 'approved', '{}', $2)", [app, pdf]);
    const ask = (await db.query(
      `INSERT INTO question_asks (application_id, question_text, question_hash, kind, options, required, sensitivity, company_key, suggestion, reason)
       VALUES ($1, 'Notice period?', 'h', 'text', '[]', true, 'high', 'acme', '30 days', 'Check it.') RETURNING id`, [app])).rows[0].id as string;
    await db.query("INSERT INTO outreach_emails (to_email, subject, body, job_ids, domain_verified) VALUES ('', 'Application', 'Hello', ARRAY[$1::uuid], false)", [jobId]);
    return { run, jobId, ask };
  }
  const more = { limits: { jobs: 5, tokens: 20000, minutes: 30 }, llm: runBody.llm, hunterKey: "made-up-hunter-key" };

  it("shows the site each job's score, questions and email, also after a reload", async () => {
    const { run, ask } = await workedRun();
    const { body } = await call("GET", "/runs/latest");
    assert.equal(body.run.id, run);
    const [first, second] = body.run.jobs;
    assert.deepEqual([first.state, first.ats], ["asking", { before: 60, score: 71, missing: ["Kafka", "Go"], ask: ["Kafka", "Go"] }]);
    assert.deepEqual(second.questions, [{ id: ask, text: "Notice period?", kind: "text", options: [], required: true, sensitive: true, companyOnly: false, suggestion: "30 days", reason: "Check it." }]);
    assert.deepEqual([second.email.to, second.email.status, second.email.evidence], ["", "draft", null]);
    const all = (await call("GET", "/runs/applications")).body.jobs;
    assert.deepEqual(all.map((job: Json) => [job.runId, job.position]), [[run, 1], [run, 2]]);
  });

  it("goes on with a finished run when the job's skill questions are answered", async () => {
    const { run } = await workedRun();
    const send = (answers: object[]) => call("POST", `/runs/${run}/jobs/1/skills`, { answers, ...more });
    assert.match((await send([{ skill: "Kafka", has: true }])).body.message, /answer every one: Go/);
    assert.equal((await send([{ skill: "Rust", has: true }])).status, 400);
    assert.equal((await db.query("SELECT 1 FROM confirmed_skills")).rowCount, 0); // a refused answer saves nothing

    const { status, body } = await send([{ skill: "Kafka", has: true, detail: " Streams at Acme. " }, { skill: "Go", has: false, detail: "ignored" }]);
    assert.deepEqual([status, body.status, body.jobs[0].state, body.limits.tokens], [200, "running", "waiting", 79000]);
    const saved = await db.query("SELECT person, skill_key, has, detail FROM confirmed_skills ORDER BY skill_key");
    assert.deepEqual(saved.rows, [
      { person: "asha@example.com", skill_key: "go", has: false, detail: null },
      { person: "asha@example.com", skill_key: "kafka", has: true, detail: "Streams at Acme." },
    ]);
    assert.deepEqual((await db.query("SELECT type, payload FROM tasks")).rows, [{ type: "auto.job", payload: { run_id: run, position: 1 } }]);
    const stored = JSON.parse(readFileSync(runLlmPath, "utf8"));
    assert.deepEqual([stored.apiKey, stored.hunterKey], ["made-up-key", "made-up-hunter-key"]);
    assert.equal((await send([{ skill: "Go", has: true }])).status, 409); // already answered
  });

  it("keeps the answers for later when another run is working", async () => {
    const { run } = await workedRun();
    assert.equal((await call("POST", "/runs", runBody)).status, 201);
    const answers = [{ skill: "Kafka", has: true }, { skill: "Go", has: false }];
    const refused = await call("POST", `/runs/${run}/jobs/1/skills`, { answers, ...more });
    assert.equal(refused.status, 409);
    assert.match(refused.body.message, /another run/);
    assert.equal((await db.query("SELECT 1 FROM confirmed_skills")).rowCount, 0);
  });

  it("takes form answers, the email's changes and what you sent or submitted, and hands out the files", async () => {
    const { run, jobId, ask } = await workedRun();
    const at = `/runs/${run}/jobs/2`;
    assert.equal((await call("POST", `${at}/answers`, { answers: [{ askId: ask, answer: "30 days", remember: "global" }] })).body.jobs[1].applicationStatus, "filling");

    assert.match((await call("POST", `${at}/email/sent`)).body.message, /no address/);
    assert.equal((await call("POST", `${at}/email`, { to: "not an address", subject: "s", body: "b" })).status, 400);
    const edited = await call("POST", `${at}/email`, { to: "priya@acme.com", subject: "Application: Apex", body: "Hello Priya" });
    assert.deepEqual([edited.body.jobs[1].email.to, edited.body.jobs[1].email.verified], ["priya@acme.com", true]);

    const resume = await fetch(`${baseUrl}${at}/resume`);
    assert.deepEqual([resume.headers.get("content-disposition"), await resume.text()], ['attachment; filename="asha-rao.pdf"', "%PDF-1.4 tailored"]);
    const file = await (await fetch(`${baseUrl}${at}/email/file`)).text();
    assert.match(file, /^X-Unsent: 1\r\nTo: priya@acme\.com\r\n/);
    assert.ok(file.includes(Buffer.from("%PDF-1.4 tailored").toString("base64")));

    assert.equal((await call("POST", `${at}/email/sent`)).body.jobs[1].email.status, "sent");
    assert.equal((await call("POST", `${at}/email`, { to: "", subject: "s", body: "b" })).status, 409);
    await db.query("UPDATE applications SET status = 'ready_to_submit' WHERE job_id = $1", [jobId]);
    assert.equal((await call("POST", `${at}/submitted`)).body.jobs[1].applicationStatus, "submitted");
    assert.equal((await call("GET", `/runs/${run}/jobs/1/resume`)).status, 404); // not prepared yet
  });

  it("lets only the listed site call /api/runs, and gives no other route to websites", async () => {
    const ask = (route: string, origin: string) => fetch(`${baseUrl}${route}`, { headers: { origin } });
    const site = await ask("/runs/ready", "https://job-finder.rupangshusu.workers.dev");
    assert.deepEqual([site.status, site.headers.get("access-control-allow-origin")], [200, "https://job-finder.rupangshusu.workers.dev"]);
    assert.equal((await ask("/runs/ready", "https://evil.example")).status, 403);
    assert.equal((await ask("/jobs", "https://job-finder.rupangshusu.workers.dev")).headers.get("access-control-allow-origin"), null);
  });
});
