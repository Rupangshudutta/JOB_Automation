import { existsSync } from "node:fs";
import path from "node:path";
import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { fillableForm } from "../apply/apply.schemas.js";
import { DbService } from "../db/db.service.js";
import type { DecisionBody, JobView, ListJobsQuery } from "./jobs.schemas.js";
import { type ApplicationStatus, transitionError } from "./state-machine.js";

/**
 * Each view is a fixed SQL condition chosen by a validated enum value, never text from the request,
 * so the query below cannot be changed by what a caller sends.
 */
const VIEW_CONDITIONS: Readonly<Record<JobView, string>> = {
  review: "j.filtered_out IS NULL AND (a.status IS NULL OR a.status = 'pending_review')",
  all: "true",
  filtered: "j.filtered_out IS NOT NULL",
  approved: "a.status IS NOT NULL AND a.status NOT IN ('pending_review', 'rejected')",
  rejected: "a.status = 'rejected'",
};

/** The columns every job list shows. The LLM score wins over the keyword score when both exist. */
const JOB_COLUMNS = `
  j.id, j.title, j.company_name AS "companyName", j.location, j.remote_type AS "remoteType",
  j.location_eligibility AS "locationEligibility", j.source, j.canonical_url AS url,
  j.experience_min AS "experienceMin", j.experience_max AS "experienceMax",
  j.posted_at AS "postedAt", j.first_seen_at AS "firstSeenAt", j.filtered_out AS "filteredOut",
  m.keyword_score AS "keywordScore", m.llm_score AS "llmScore",
  COALESCE(m.llm_score, m.keyword_score, 0) AS score,
  COALESCE(a.status, 'pending_review') AS status`;

const JOB_JOINS = `
  FROM jobs j
  CROSS JOIN LATERAL (
    SELECT max(score) FILTER (WHERE scorer = 'keyword-v1') AS keyword_score,
           max(score) FILTER (WHERE scorer LIKE 'llm:%') AS llm_score
    FROM job_matches
    WHERE job_id = j.id
  ) m
  LEFT JOIN applications a ON a.job_id = j.id`;

export interface JobSummary {
  id: string;
  title: string;
  companyName: string;
  location: string | null;
  remoteType: string;
  locationEligibility: string;
  source: string;
  url: string;
  experienceMin: number | null;
  experienceMax: number | null;
  postedAt: Date | null;
  firstSeenAt: Date;
  filteredOut: string | null;
  keywordScore: number | null;
  llmScore: number | null;
  score: number;
  status: ApplicationStatus;
}

export interface JobPage {
  /** Jobs matching the filters, before the limit. */
  total: number;
  jobs: JobSummary[];
}

export interface DecisionResult {
  jobId: string;
  status: ApplicationStatus;
  previousStatus: ApplicationStatus;
  changed: boolean;
}

@Injectable()
export class JobsService {
  constructor(private readonly db: DbService) {}

  /** One page of jobs, plus how many match in total so the UI can say when the list is cut off. */
  async list(query: ListJobsQuery): Promise<JobPage> {
    const params: unknown[] = [query.minScore, query.limit];
    let posted = "";
    if (query.postedWithinHours !== undefined) {
      params.push(query.postedWithinHours);
      posted = `AND j.posted_at >= now() - make_interval(hours => $${params.length})`;
    }
    // The window count runs before LIMIT, so it counts every matching job, not just this page.
    const rows = await this.db.query<JobSummary & { total: string }>(
      `SELECT ${JOB_COLUMNS}, count(*) OVER () AS total
       ${JOB_JOINS}
       WHERE j.duplicate_of IS NULL
         AND (${VIEW_CONDITIONS[query.view]})
         AND COALESCE(m.llm_score, m.keyword_score, 0) >= $1
         ${posted}
       ORDER BY score DESC, j.first_seen_at DESC
       LIMIT $2`,
      params,
    );
    const total = Number(rows[0]?.total ?? 0);
    return { total, jobs: rows.map(({ total: _total, ...job }) => job) };
  }

  async get(jobId: string) {
    const [job] = await this.db.query(
      `SELECT ${JOB_COLUMNS}, j.description_md AS "descriptionMd", j.duplicate_of AS "duplicateOf",
              a.id AS "applicationId", a.notes, a.decided_at AS "decidedAt", a.apply_url AS "applyUrl"
       ${JOB_JOINS}
       WHERE j.id = $1`,
      [jobId],
    );
    if (!job) throw new NotFoundException(`Job ${jobId} not found`);
    const matches = await this.db.query(
      `SELECT scorer, profile_version AS "profileVersion", score, result, created_at AS "createdAt"
       FROM job_matches WHERE job_id = $1 ORDER BY created_at`,
      [jobId],
    );
    const events = job.applicationId
      ? await this.db.query(
          `SELECT from_status AS "from", to_status AS "to", actor, detail, at
           FROM application_events WHERE application_id = $1 ORDER BY at, id`,
          [job.applicationId],
        )
      : [];
    // The latest tailored resume (Phase 2), with the validator's report and the bullet-by-bullet diff.
    const [resume] = job.applicationId
      ? await this.db.query(
          `SELECT version, status, content, report, pdf_path IS NOT NULL AS "hasPdf", model,
                  created_at AS "createdAt", approved_at AS "approvedAt"
           FROM resume_versions WHERE application_id = $1 ORDER BY version DESC LIMIT 1`,
          [job.applicationId],
        )
      : [];
    // Phase 4: application addresses found in this posting (only ever from the posting itself).
    const contacts = await this.db.query(
      `SELECT email, sentence, domain_verified AS "domainVerified" FROM contacts WHERE job_id = $1 ORDER BY created_at`,
      [jobId],
    );
    // Phase 3: questions the form filler asked you, and what its latest run filled or left for you.
    const asks = job.applicationId
      ? await this.db.query(
          `SELECT id, question_text AS "questionText", kind, options, required, sensitivity,
                  suggested_scope AS "suggestedScope", expires_days AS "expiresDays", suggestion, reason, status, answer
           FROM question_asks WHERE application_id = $1 ORDER BY required DESC, created_at, question_text`,
          [job.applicationId],
        )
      : [];
    const [fill] = job.applicationId
      ? await this.db.query(
          `SELECT outcome, ats, url, report, screenshot_path IS NOT NULL AS "hasScreenshot", created_at AS "createdAt"
           FROM fill_runs WHERE application_id = $1 ORDER BY created_at DESC LIMIT 1`,
          [job.applicationId],
        )
      : [];
    const formUrl: string = job.applyUrl ?? job.url;
    return {
      ...job, matches, events, resume: resume ?? null, contacts,
      formUrl, fillable: fillableForm(formUrl) !== null, asks, fill: fill ?? null,
    };
  }

  /**
   * Approve or reject one job. Creates its application row on first decision, checks the move
   * against the state machine, and writes an audit event, all in one transaction.
   * Deciding the same thing twice (a double click) changes nothing and is not an error.
   */
  async decide(jobId: string, body: DecisionBody): Promise<DecisionResult> {
    const to: ApplicationStatus = body.decision === "approve" ? "approved" : "rejected";
    return this.db.transaction(async (tx) => {
      const job = await tx.query("SELECT 1 FROM jobs WHERE id = $1", [jobId]);
      if (job.rowCount === 0) throw new NotFoundException(`Job ${jobId} not found`);

      await tx.query("INSERT INTO applications (job_id) VALUES ($1) ON CONFLICT (job_id) DO NOTHING", [jobId]);
      // FOR UPDATE: a second decision on the same job waits here until this one commits.
      const { rows } = await tx.query<{ id: string; status: ApplicationStatus }>(
        "SELECT id, status FROM applications WHERE job_id = $1 FOR UPDATE",
        [jobId],
      );
      const application = rows[0];
      if (!application) throw new Error(`application for job ${jobId} vanished inside its own transaction`);

      const from = application.status;
      if (from === to) return { jobId, status: to, previousStatus: from, changed: false };
      const problem = transitionError(from, to);
      if (problem) throw new ConflictException(problem);

      await tx.query(
        `UPDATE applications
         SET status = $2, decided_at = now(), notes = COALESCE($3, notes), updated_at = now()
         WHERE id = $1`,
        [application.id, to, body.notes ?? null],
      );
      const event = await tx.query<{ id: string }>(
        `INSERT INTO application_events (application_id, from_status, to_status, actor, detail)
         VALUES ($1, $2, $3, 'user', $4) RETURNING id`,
        [application.id, from, to, body.notes ? { notes: body.notes } : null],
      );
      // Approving starts Phase 2: the worker tailors the resume. Same transaction, so no approval is ever missed.
      if (to === "approved") await enqueueTailor(tx, application.id, event.rows[0]?.id ?? "0");
      return { jobId, status: to, previousStatus: from, changed: true };
    });
  }

  /** You approve the latest tailored draft: it becomes the resume used to apply. */
  async approveResume(jobId: string): Promise<{ jobId: string; status: ApplicationStatus; version: number }> {
    return this.db.transaction(async (tx) => {
      const application = await lockApplication(tx, jobId);
      const problem = transitionError(application.status, "ready_to_apply");
      if (problem) throw new ConflictException(`The resume is not waiting for review (${problem})`);
      const { rows } = await tx.query<{ id: string; version: number; status: string }>(
        "SELECT id, version, status FROM resume_versions WHERE application_id = $1 ORDER BY version DESC LIMIT 1",
        [application.id],
      );
      const latest = rows[0];
      if (!latest) throw new ConflictException("There is no tailored resume to approve yet.");
      if (latest.status !== "draft") {
        throw new ConflictException(`Version ${latest.version} failed the truth checks, so it cannot be used. Regenerate it.`);
      }
      await tx.query("UPDATE resume_versions SET status = 'approved', approved_at = now() WHERE id = $1", [latest.id]);
      await recordMove(tx, application.id, application.status, "ready_to_apply", { resumeVersion: latest.version });
      // Phase 4: look for a contact email in the posting and draft an email you send yourself.
      await tx.query(
        `INSERT INTO tasks (type, payload, idempotency_key)
         VALUES ('outreach.draft', jsonb_build_object('application_id', $1::text), $2)
         ON CONFLICT (idempotency_key) DO NOTHING`,
        [application.id, `outreach.draft:${application.id}:${latest.version}`],
      );
      return { jobId, status: "ready_to_apply" as const, version: latest.version };
    });
  }

  /** Ask the worker for a fresh draft (for example after editing your fact store). */
  async regenerateResume(jobId: string): Promise<{ jobId: string; status: ApplicationStatus }> {
    return this.db.transaction(async (tx) => {
      const application = await lockApplication(tx, jobId);
      const problem = transitionError(application.status, "tailoring");
      if (problem) throw new ConflictException(`A new draft can only be made while the resume is in review (${problem})`);
      const eventId = await recordMove(tx, application.id, application.status, "tailoring", { regenerate: true });
      await enqueueTailor(tx, application.id, eventId);
      return { jobId, status: "tailoring" as const };
    });
  }

  /** The PDF of the approved version, or of the latest draft if none is approved. Only files under output/. */
  async resumePdf(jobId: string, outputDir: string): Promise<{ path: string; filename: string }> {
    const [row] = await this.db.query<{ pdf_path: string | null }>(
      `SELECT v.pdf_path FROM resume_versions v JOIN applications a ON a.id = v.application_id
       WHERE a.job_id = $1 AND v.pdf_path IS NOT NULL
       ORDER BY (v.status = 'approved') DESC, v.version DESC LIMIT 1`,
      [jobId],
    );
    if (!row?.pdf_path) throw new NotFoundException("This job has no tailored resume PDF yet.");
    const root = path.resolve(outputDir) + path.sep;
    const file = path.resolve(row.pdf_path);
    if (!file.startsWith(root)) throw new NotFoundException("The resume PDF is outside Nana's output folder.");
    if (!existsSync(file)) throw new NotFoundException("The resume PDF file is missing. Regenerate the resume.");
    return { path: file, filename: path.basename(file) };
  }
}

export async function lockApplication(tx: PoolClient, jobId: string): Promise<{ id: string; status: ApplicationStatus }> {
  const { rows } = await tx.query<{ id: string; status: ApplicationStatus }>(
    "SELECT id, status FROM applications WHERE job_id = $1 FOR UPDATE",
    [jobId],
  );
  if (!rows[0]) throw new NotFoundException(`Job ${jobId} has no application yet. Approve it first.`);
  return rows[0];
}

export async function recordMove(
  tx: PoolClient, applicationId: string, from: ApplicationStatus, to: ApplicationStatus, detail: Record<string, unknown>,
): Promise<string> {
  await tx.query("UPDATE applications SET status = $2, updated_at = now() WHERE id = $1", [applicationId, to]);
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO application_events (application_id, from_status, to_status, actor, detail)
     VALUES ($1, $2, $3, 'user', $4) RETURNING id`,
    [applicationId, from, to, detail],
  );
  return rows[0]?.id ?? "0";
}

/** One tailoring task per approval or regenerate click; the event id keeps the key unique. */
async function enqueueTailor(tx: PoolClient, applicationId: string, eventId: string): Promise<void> {
  await tx.query(
    `INSERT INTO tasks (type, payload, idempotency_key)
     VALUES ('tailor.resume', jsonb_build_object('application_id', $1::text), $2)
     ON CONFLICT (idempotency_key) DO NOTHING`,
    [applicationId, `tailor.resume:${applicationId}:${eventId}`],
  );
}
