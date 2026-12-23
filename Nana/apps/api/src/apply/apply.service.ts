import { existsSync } from "node:fs";
import path from "node:path";
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { DbService } from "../db/db.service.js";
import { lockApplication, recordMove } from "../jobs/jobs.service.js";
import { type ApplicationStatus, transitionError } from "../jobs/state-machine.js";
import { type AnswerEdit, type AnswersBody, type FillBody, fillableForm } from "./apply.schemas.js";

const UNSUPPORTED =
  "Nana can fill Greenhouse, Lever and Ashby forms. Open the posting, click Apply, and paste the address of the " +
  "application form it leads to (for example https://job-boards.greenhouse.io/acme/jobs/123). Otherwise apply yourself " +
  "and click \"I applied myself\".";

interface AskRow {
  id: string;
  application_id: string;
  question_text: string;
  question_hash: string;
  kind: string;
  options: string[];
  sensitivity: string;
  company_key: string;
  expires_days: number | null;
}

/**
 * Phase 3: the form filler's API. Nana fills the form in its own browser window; you check it and
 * click Submit there. Answers you give can be remembered for later forms (answer memory).
 */
@Injectable()
export class ApplyService {
  constructor(private readonly db: DbService) {}

  /** Start (or restart) filling the application form. Optionally sets the employer's form address first. */
  async fill(jobId: string, body: FillBody): Promise<{ jobId: string; status: ApplicationStatus }> {
    if (body.applyUrl !== undefined && !fillableForm(body.applyUrl)) throw new BadRequestException(UNSUPPORTED);
    return this.db.transaction(async (tx) => {
      const application = await lockApplication(tx, jobId);
      const problem = transitionError(application.status, "filling");
      if (problem) throw new ConflictException(`Approve a tailored resume before filling the form (${problem})`);
      if (body.applyUrl !== undefined) {
        await tx.query("UPDATE applications SET apply_url = $2 WHERE id = $1", [application.id, body.applyUrl]);
      }
      const { rows } = await tx.query<{ url: string }>(
        "SELECT COALESCE(a.apply_url, j.canonical_url) AS url FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.id = $1",
        [application.id],
      );
      if (!fillableForm(rows[0]?.url ?? "")) throw new BadRequestException(UNSUPPORTED);
      const eventId = await recordMove(tx, application.id, application.status, "filling", { applyUrl: rows[0]?.url });
      await enqueueFill(tx, application.id, eventId);
      return { jobId, status: "filling" as const };
    });
  }

  /** Your answers to the questions Nana asked. When none of the required ones is left, filling resumes. */
  async answer(jobId: string, body: AnswersBody): Promise<{ jobId: string; status: ApplicationStatus; open: number }> {
    return this.db.transaction(async (tx) => {
      const application = await lockApplication(tx, jobId);
      if (application.status !== "needs_input") {
        throw new ConflictException(`This application is ${application.status}; Nana is not waiting for answers.`);
      }
      for (const given of body.answers) {
        const { rows } = await tx.query<AskRow>("SELECT * FROM question_asks WHERE id = $1 AND application_id = $2", [
          given.askId,
          application.id,
        ]);
        const ask = rows[0];
        if (!ask) throw new NotFoundException(`Question ${given.askId} does not belong to this job.`);
        const problem = optionProblem(ask, given.answer);
        if (problem) throw new BadRequestException(problem);
        const answerId = given.remember === "no" ? null : await remember(tx, ask, given.answer, given.remember);
        await tx.query(
          "UPDATE question_asks SET status = 'answered', answer = $2, answer_id = $3, answered_at = now() WHERE id = $1",
          [ask.id, given.answer, answerId],
        );
      }
      const { rows } = await tx.query<{ open: string }>(
        "SELECT count(*) AS open FROM question_asks WHERE application_id = $1 AND status = 'open' AND required",
        [application.id],
      );
      const open = Number(rows[0]?.open ?? 0);
      if (open > 0) return { jobId, status: application.status, open };
      const eventId = await recordMove(tx, application.id, application.status, "filling", { answered: body.answers.length });
      await enqueueFill(tx, application.id, eventId);
      return { jobId, status: "filling" as const, open };
    });
  }

  /** You submitted the form yourself (or applied on LinkedIn, Naukri or the company site). */
  async submitted(jobId: string): Promise<{ jobId: string; status: ApplicationStatus }> {
    return this.db.transaction(async (tx) => {
      const application = await lockApplication(tx, jobId);
      if (application.status === "submitted") return { jobId, status: "submitted" as const };
      const problem = transitionError(application.status, "submitted");
      if (problem) throw new ConflictException(problem);
      await recordMove(tx, application.id, application.status, "submitted", {});
      return { jobId, status: "submitted" as const };
    });
  }

  /** The screenshot of the latest filled form. Only files under output/. */
  async screenshot(jobId: string, outputDir: string): Promise<string> {
    const [row] = await this.db.query<{ screenshot_path: string | null }>(
      `SELECT f.screenshot_path FROM fill_runs f JOIN applications a ON a.id = f.application_id
       WHERE a.job_id = $1 AND f.screenshot_path IS NOT NULL ORDER BY f.created_at DESC LIMIT 1`,
      [jobId],
    );
    if (!row?.screenshot_path) throw new NotFoundException("Nana has not filled this form yet.");
    const file = path.resolve(row.screenshot_path);
    if (!file.startsWith(path.resolve(outputDir) + path.sep)) throw new NotFoundException("The screenshot is outside Nana's output folder.");
    if (!existsSync(file)) throw new NotFoundException("The screenshot file is missing. Click Fill again.");
    return file;
  }

  /** Everything in answer memory, for the Answers tab and for copying into LinkedIn or Naukri forms. */
  listAnswers() {
    return this.db.query(
      `SELECT id, question_text AS "questionText", answer, sensitivity, scope_company AS "scopeCompany",
              expires_at AS "expiresAt", expires_at IS NOT NULL AND expires_at < now() AS expired,
              updated_at AS "updatedAt", last_used_at AS "lastUsedAt"
       FROM answers ORDER BY lower(question_text), scope_company NULLS FIRST`,
    );
  }

  async editAnswer(id: string, body: AnswerEdit) {
    const [row] = await this.db.query<{ id: string }>(
      `UPDATE answers SET answer = $2, updated_at = now(),
              expires_at = CASE WHEN expires_at IS NULL THEN NULL ELSE now() + interval '30 days' END
       WHERE id = $1 RETURNING id`,
      [id, body.answer],
    );
    if (!row) throw new NotFoundException(`Answer ${id} not found`);
    return { id, answer: body.answer };
  }

  async deleteAnswer(id: string) {
    const [row] = await this.db.query<{ id: string }>("DELETE FROM answers WHERE id = $1 RETURNING id", [id]);
    if (!row) throw new NotFoundException(`Answer ${id} not found`);
    return { id, deleted: true };
  }
}

/** A dropdown, radio or yes/no answer must be one of the form's own options (design 8.3, option mismatch). */
function optionProblem(ask: AskRow, answer: string): string | null {
  if (!ask.options.length) return null;
  const parts = ask.kind === "checkboxes" ? answer.split("\n").filter((part) => part.trim()) : [answer];
  const unknown = parts.filter((part) => !ask.options.includes(part));
  return unknown.length ? `"${unknown.join(", ")}" is not one of the options for "${ask.question_text}".` : null;
}

async function remember(tx: PoolClient, ask: AskRow, answer: string, scope: "global" | "company"): Promise<string> {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO answers (question_text, question_hash, answer, sensitivity, scope_company, expires_at)
     VALUES ($1, $2, $3, $4, $5, CASE WHEN $6::int IS NULL THEN NULL ELSE now() + make_interval(days => $6::int) END)
     ON CONFLICT (question_hash, COALESCE(scope_company, '')) DO UPDATE SET
       answer = EXCLUDED.answer, sensitivity = EXCLUDED.sensitivity, expires_at = EXCLUDED.expires_at,
       question_text = EXCLUDED.question_text, updated_at = now()
     RETURNING id`,
    [ask.question_text, ask.question_hash, answer, ask.sensitivity, scope === "company" ? ask.company_key : null, ask.expires_days],
  );
  return rows[0]?.id ?? "";
}

/** One fill per click or per round of answers. Two attempts: a fill that fails twice goes to manual. */
async function enqueueFill(tx: PoolClient, applicationId: string, eventId: string): Promise<void> {
  await tx.query(
    `INSERT INTO tasks (type, payload, idempotency_key, max_attempts)
     VALUES ('apply.fill', jsonb_build_object('application_id', $1::text), $2, 2)
     ON CONFLICT (idempotency_key) DO NOTHING`,
    [applicationId, `apply.fill:${applicationId}:${eventId}`],
  );
}
