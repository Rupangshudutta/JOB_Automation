import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { fillableForm } from "../apply/apply.schemas.js";
import { APP_CONFIG, type AppConfig } from "../config.js";
import { DbService } from "../db/db.service.js";
import type { RunPosting, StartRunBody } from "./runs.schemas.js";

export interface RunView {
  id: string;
  status: "running" | "done" | "stopped" | "failed";
  message: string | null;
  resumeName: string;
  /** The name and contact details Nana read from the resume and will type into forms. */
  applicant: { name: string; email: string | null; phone: string | null; location: string | null; tailored: boolean } | null;
  model: string;
  limits: { jobs: number; tokens: number; deadlineAt: Date };
  tokensUsed: number;
  tokensEstimated: boolean;
  aiCalls: number;
  createdAt: Date;
  finishedAt: Date | null;
  jobs: RunJobView[];
}

export interface RunJobView {
  position: number;
  title: string;
  company: string;
  url: string;
  state: "waiting" | "working" | "prepared" | "skipped";
  reason: string | null;
  fitScore: number | null;
  jobId: string | null;
  /** Where the application stands now, e.g. needs_input, ready_to_submit or submitted. */
  applicationStatus: string | null;
  openQuestions: number;
}

/** Forms Nana can fill go first; inside each group the site's order (best match first) stays. */
export function fillableFirst(jobs: readonly RunPosting[]): RunPosting[] {
  const canFill = (job: RunPosting) => fillableForm(job.applyUrl) !== null || fillableForm(job.url) !== null;
  return [...jobs.filter(canFill), ...jobs.filter((job) => !canFill(job))];
}

/**
 * Go with AI: takes what the Job Finder site sends, stores it, and queues the first step for the worker.
 * The API key goes into a git-ignored file for as long as the run works. It never enters the database.
 */
@Injectable()
export class RunsService {
  constructor(
    private readonly db: DbService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async start(body: StartRunBody): Promise<RunView> {
    const id = randomUUID();
    const resumeKey = await this.saveResume(body.resume);
    const jobs = fillableFirst(body.jobs);
    try {
      await this.db.transaction(async (tx) => {
        await tx.query(
          `INSERT INTO auto_runs (id, resume_key, resume_name, profile, max_jobs, max_tokens, deadline_at, model)
           VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(mins => $7), $8)`,
          [id, resumeKey, body.resume.name, body.profile, body.limits.jobs, body.limits.tokens, body.limits.minutes, body.llm.model],
        );
        for (const [index, posting] of jobs.entries()) {
          await tx.query("INSERT INTO auto_run_jobs (run_id, position, posting) VALUES ($1, $2, $3)", [id, index + 1, posting]);
        }
        await tx.query(
          `INSERT INTO tasks (type, payload, idempotency_key, priority)
           VALUES ('auto.start', jsonb_build_object('run_id', $1::text), $2, 3)`,
          [id, `auto.start:${id}`],
        );
        // Last inside the transaction: the worker cannot see the task before the settings it needs are there.
        await this.saveLlm({ runId: id, ...body.llm });
      });
    } catch (error) {
      if ((error as { constraint?: string }).constraint === "auto_runs_one_running") {
        const [running] = await this.db.query<{ id: string }>("SELECT id FROM auto_runs WHERE status = 'running'");
        throw new ConflictException({ message: "Nana is already working on a run.", runId: running?.id ?? null });
      }
      throw error;
    }
    return this.get(id);
  }

  async get(id: string): Promise<RunView> {
    const [run] = await this.db.query(
      `SELECT id, status, message, resume_name AS "resumeName", applicant, model, max_jobs, max_tokens, deadline_at,
              tokens_used AS "tokensUsed", tokens_estimated AS "tokensEstimated", ai_calls AS "aiCalls",
              created_at AS "createdAt", finished_at AS "finishedAt"
       FROM auto_runs WHERE id = $1`,
      [id],
    );
    if (!run) throw new NotFoundException("Nana has no such run.");
    const jobs = await this.db.query<RunJobView>(
      `SELECT r.position, r.posting->>'title' AS title, r.posting->>'company' AS company, r.posting->>'url' AS url,
              r.state, r.reason, r.fit_score AS "fitScore", a.job_id AS "jobId", a.status AS "applicationStatus",
              (SELECT count(*)::int FROM question_asks q WHERE q.application_id = a.id AND q.status = 'open' AND q.required) AS "openQuestions"
       FROM auto_run_jobs r LEFT JOIN applications a ON a.id = r.application_id
       WHERE r.run_id = $1 ORDER BY r.position`,
      [id],
    );
    const { max_jobs, max_tokens, deadline_at, ...rest } = run;
    return { ...rest, limits: { jobs: max_jobs, tokens: max_tokens, deadlineAt: deadline_at }, jobs } as RunView;
  }

  /** Stop: no new AI call and no new form. A form Nana is typing in at this moment is finished, never submitted. */
  async stop(id: string): Promise<RunView> {
    const stopped = await this.db.query(
      `UPDATE auto_runs SET status = 'stopped', message = 'You stopped the run.', finished_at = COALESCE(finished_at, now())
       WHERE id = $1 AND status IN ('running', 'done') RETURNING id`,
      [id],
    );
    if (stopped.length) {
      await this.db.query(
        "UPDATE auto_run_jobs SET state = 'skipped', reason = 'You stopped the run before this job.', updated_at = now() WHERE run_id = $1 AND state = 'waiting'",
        [id],
      );
      await this.forgetLlm(id);
    }
    return this.get(id);
  }

  /** The text's own hash names the files, so the same resume is stored, and read by the AI, once. */
  private async saveResume(resume: StartRunBody["resume"]): Promise<string> {
    const key = createHash("sha256").update(resume.text, "utf8").digest("hex");
    await mkdir(this.config.siteResumeDir, { recursive: true });
    await writeFile(path.join(this.config.siteResumeDir, `${key}.txt`), resume.text, "utf8");
    if (resume.pdfBase64) await writeFile(path.join(this.config.siteResumeDir, `${key}.pdf`), Buffer.from(resume.pdfBase64, "base64"));
    return key;
  }

  private async saveLlm(settings: Record<string, unknown>): Promise<void> {
    const temporary = `${this.config.runLlmPath}.new`;
    await writeFile(temporary, JSON.stringify(settings), { mode: 0o600 });
    await chmod(temporary, 0o600); // also when an old file was there; Windows ignores it and uses the folder's own rights
    await rename(temporary, this.config.runLlmPath); // all or nothing: the worker never reads half a file
  }

  private async forgetLlm(runId: string): Promise<void> {
    try {
      const stored = JSON.parse(await readFile(this.config.runLlmPath, "utf8")) as { runId?: string };
      if (stored.runId === runId) await rm(this.config.runLlmPath, { force: true });
    } catch {
      // Already gone: the worker deletes it too, when the run ends.
    }
  }
}
