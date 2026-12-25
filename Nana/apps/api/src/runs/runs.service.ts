import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { fillableForm } from "../apply/apply.schemas.js";
import { APP_CONFIG, type AppConfig } from "../config.js";
import { DbService } from "../db/db.service.js";
import type { RunPosting, SkillAnswersBody, StartRunBody } from "./runs.schemas.js";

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
  state: "waiting" | "working" | "asking" | "prepared" | "skipped";
  reason: string | null;
  /** The site's match score. */
  fitScore: number | null;
  /** The resume against this posting, by Nana's own measure (agents/nana_agents/tailoring/ats.py). */
  ats: { before: number | null; score: number | null; missing: string[]; ask: string[] } | null;
  jobId: string | null;
  /** Where the application stands now, e.g. needs_input, ready_to_submit or submitted. */
  applicationStatus: string | null;
  openQuestions: number;
  /** What the form asks and Nana does not know, or must not reuse without asking. */
  questions: RunQuestion[];
  email: RunEmail | null;
  emailNote: string | null;
  runId: string;
}

export interface RunQuestion {
  id: string;
  text: string;
  kind: string;
  options: string[];
  required: boolean;
  /** Used for this job only unless the person says otherwise. */
  sensitive: boolean;
  companyOnly: boolean;
  suggestion: string | null;
  reason: string;
}

export interface RunEmail {
  to: string;
  subject: string;
  body: string;
  status: "draft" | "sent" | "skipped";
  /** The address is on the company's own domain. */
  verified: boolean;
  /** Where the address came from. */
  evidence: string | null;
}

/** One run job with everything the site shows about it. $1 is the run id where `WHERE` uses it. */
const JOB_VIEW = `
  SELECT r.run_id AS "runId", r.position, r.posting->>'title' AS title, r.posting->>'company' AS company, r.posting->>'url' AS url,
         r.state, r.reason, r.fit_score AS "fitScore", r.email_note AS "emailNote", a.job_id AS "jobId", a.status AS "applicationStatus",
         CASE WHEN r.ats ? 'score' OR r.ats ? 'before' THEN jsonb_build_object(
           'before', r.ats->'before', 'score', r.ats->'score', 'missing', COALESCE(r.ats->'missing', '[]'),
           'ask', CASE WHEN r.state = 'asking' THEN jsonb_path_query_array(r.ats, '$.ask[*].skill') ELSE '[]' END) END AS ats,
         (SELECT count(*)::int FROM question_asks q WHERE q.application_id = a.id AND q.status = 'open' AND q.required) AS "openQuestions",
         CASE WHEN a.status = 'needs_input' THEN COALESCE((
           SELECT jsonb_agg(jsonb_build_object('id', q.id, 'text', q.question_text, 'kind', q.kind, 'options', q.options, 'required', q.required,
             'sensitive', q.sensitivity = 'high', 'companyOnly', q.suggested_scope = 'company', 'suggestion', q.suggestion, 'reason', q.reason)
             ORDER BY q.required DESC, q.created_at, q.id)
           FROM question_asks q WHERE q.application_id = a.id AND q.status = 'open'), '[]') ELSE '[]' END AS questions,
         (SELECT jsonb_build_object('to', o.to_email, 'subject', o.subject, 'body', o.body, 'status', o.status, 'verified', o.domain_verified,
                   'evidence', (SELECT c.sentence FROM contacts c WHERE o.to_email <> '' AND lower(c.email) = lower(o.to_email) ORDER BY c.created_at LIMIT 1))
          FROM outreach_emails o WHERE a.job_id = ANY(o.job_ids) ORDER BY o.created_at DESC LIMIT 1) AS email
  FROM auto_run_jobs r LEFT JOIN applications a ON a.id = r.application_id`;

/** A form Nana can fill is worth this many points of match: enough to break near ties, not to beat a better job. */
const FILLABLE_BONUS = 10;

/** Best match first. Between jobs that match about equally, the one whose form Nana can fill goes first. */
export function bestFirst(jobs: readonly RunPosting[]): RunPosting[] {
  const rank = (job: RunPosting) => (job.matchScore ?? 0) + (fillableForm(job.applyUrl) || fillableForm(job.url) ? FILLABLE_BONUS : 0);
  return [...jobs].sort((a, b) => rank(b) - rank(a)); // sort is stable: equal jobs keep the site's order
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
    const jobs = bestFirst(body.jobs);
    try {
      await this.db.transaction(async (tx) => {
        await tx.query(
          `INSERT INTO auto_runs (id, resume_key, resume_name, profile, max_jobs, max_tokens, deadline_at, model)
           VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(mins => $7), $8)`,
          [id, resumeKey, body.resume.name, body.profile, body.limits.jobs, body.limits.tokens, body.limits.minutes, body.llm.model],
        );
        for (const [index, posting] of jobs.entries()) {
          await tx.query("INSERT INTO auto_run_jobs (run_id, position, posting, fit_score) VALUES ($1, $2, $3, $4)", [
            id,
            index + 1,
            posting,
            posting.matchScore,
          ]);
        }
        await tx.query(
          `INSERT INTO tasks (type, payload, idempotency_key, priority)
           VALUES ('auto.start', jsonb_build_object('run_id', $1::text), $2, 3)`,
          [id, `auto.start:${id}`],
        );
        // Last inside the transaction: the worker cannot see the task before the settings it needs are there.
        await this.saveLlm({ runId: id, ...body.llm, hunterKey: body.hunterKey });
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
    const jobs = await this.db.query<RunJobView>(`${JOB_VIEW} WHERE r.run_id = $1 ORDER BY r.position`, [id]);
    const { max_jobs, max_tokens, deadline_at, ...rest } = run;
    return { ...rest, limits: { jobs: max_jobs, tokens: max_tokens, deadlineAt: deadline_at }, jobs } as RunView;
  }

  /** The newest run, so the site can show it again after a reload. */
  async latest(): Promise<{ run: RunView | null }> {
    const [row] = await this.db.query<{ id: string }>("SELECT id FROM auto_runs ORDER BY created_at DESC LIMIT 1");
    return { run: row ? await this.get(row.id) : null };
  }

  /** Every application any run has prepared or is asking about, newest first. */
  async applications(): Promise<{ jobs: RunJobView[] }> {
    const jobs = await this.db.query<RunJobView>(
      `SELECT * FROM (SELECT DISTINCT ON (v.url) v.*, n.created_at AS "createdAt" FROM (${JOB_VIEW} WHERE r.state IN ('prepared', 'asking')) v
         JOIN auto_runs n ON n.id = v."runId" ORDER BY v.url, n.created_at DESC) latest
       ORDER BY "createdAt" DESC, position LIMIT 200`,
    );
    return { jobs };
  }

  /**
   * The person's answers about skills a job wants. Remembers them for later jobs, then prepares this job again.
   * A run that has ended opens again for it, with the limits sent along.
   */
  async answerSkills(id: string, position: number, body: SkillAnswersBody): Promise<RunView> {
    try {
      await this.db.transaction(async (tx) => {
        const run = await tx.query<{ status: string; person: string | null }>(
          "SELECT status, lower(applicant->>'email') AS person FROM auto_runs WHERE id = $1 FOR UPDATE",
          [id],
        );
        const job = await tx.query<{ state: string; ask: { skill: string; key: string }[] | null }>(
          "SELECT state, ats->'ask' AS ask FROM auto_run_jobs WHERE run_id = $1 AND position = $2 FOR UPDATE",
          [id, position],
        );
        const [owner, row] = [run.rows[0], job.rows[0]];
        if (!owner?.person || !row) throw new NotFoundException("Nana has no such job.");
        if (row.state !== "asking") throw new ConflictException("Nana is not waiting for answers about this job.");
        const asked = new Map((row.ask ?? []).map((item) => [item.skill, item.key]));
        for (const { skill, has, detail } of body.answers) {
          const key = asked.get(skill);
          if (key === undefined) throw new BadRequestException(`Nana did not ask about "${skill}".`);
          asked.delete(skill);
          await tx.query(
            `INSERT INTO confirmed_skills (person, skill_key, skill, has, detail) VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (person, skill_key) DO UPDATE SET skill = EXCLUDED.skill, has = EXCLUDED.has, detail = EXCLUDED.detail, updated_at = now()`,
            [owner.person, key, skill, has, has ? detail || null : null],
          );
        }
        if (asked.size) throw new BadRequestException(`Please answer every one: ${[...asked.keys()].join(", ")}.`);
        const { rows } = await tx.query<{ round: number }>(
          `UPDATE auto_run_jobs SET state = 'waiting', round = round + 1, reason = NULL, updated_at = now()
           WHERE run_id = $1 AND position = $2 RETURNING round`,
          [id, position],
        );
        if (owner.status !== "running") {
          await tx.query(
            `UPDATE auto_runs SET status = 'running', message = NULL, finished_at = NULL, model = $2,
                    max_tokens = LEAST(tokens_used + $3, 5000000), deadline_at = now() + make_interval(mins => $4) WHERE id = $1`,
            [id, body.llm.model, body.limits.tokens, body.limits.minutes],
          );
          await this.saveLlm({ runId: id, ...body.llm, hunterKey: body.hunterKey });
        }
        // Same key as queue_job in agents/nana_agents/auto/steps.py, so the running worker cannot queue it twice.
        await tx.query(
          `INSERT INTO tasks (type, payload, idempotency_key) VALUES ('auto.job', jsonb_build_object('run_id', $1::text, 'position', $2::int), $3)
           ON CONFLICT (idempotency_key) DO NOTHING`,
          [id, position, `auto.job:${id}:${position}:${rows[0]?.round}`],
        );
      });
    } catch (error) {
      if ((error as { constraint?: string }).constraint === "auto_runs_one_running") {
        throw new ConflictException("Nana is working on another run. Send these answers again when it has finished.");
      }
      throw error;
    }
    return this.get(id);
  }

  /** The application behind one job of a run. */
  async application(id: string, position: number): Promise<{ jobId: string }> {
    const [row] = await this.db.query<{ jobId: string }>(
      `SELECT a.job_id AS "jobId" FROM auto_run_jobs r JOIN applications a ON a.id = r.application_id WHERE r.run_id = $1 AND r.position = $2`,
      [id, position],
    );
    if (!row) throw new NotFoundException("Nana has not prepared this job.");
    return row;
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
