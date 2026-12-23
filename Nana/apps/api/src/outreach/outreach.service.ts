import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { DbService } from "../db/db.service.js";

/** Design section 9.4: at most this many emails a day, and never the same address twice in RECENT_DAYS. */
export const DAILY_LIMIT = 10;
export const RECENT_DAYS = 30;

export interface OutreachJob {
  jobId: string;
  title: string;
  companyName: string;
  url: string;
}

export interface OutreachEmail {
  id: string;
  toEmail: string;
  subject: string;
  body: string;
  domainVerified: boolean;
  status: "draft" | "sent" | "skipped";
  model: string | null;
  createdAt: Date;
  sentAt: Date | null;
  jobs: OutreachJob[];
  /** The posting sentence the address came from: proof that Nana did not guess it. */
  evidence: string | null;
}

const EMAIL_COLUMNS = `
  o.id, o.to_email AS "toEmail", o.subject, o.body, o.domain_verified AS "domainVerified", o.status, o.model,
  o.created_at AS "createdAt", o.sent_at AS "sentAt",
  COALESCE((SELECT json_agg(json_build_object('jobId', j.id, 'title', j.title, 'companyName', j.company_name,
                                              'url', j.canonical_url) ORDER BY j.title)
            FROM jobs j WHERE j.id = ANY(o.job_ids)), '[]'::json) AS jobs,
  (SELECT c.sentence FROM contacts c WHERE lower(c.email) = lower(o.to_email) ORDER BY c.created_at LIMIT 1) AS evidence`;

/** Drafts are written by the worker; you send them yourself. This service only tracks what you did. */
@Injectable()
export class OutreachService {
  constructor(private readonly db: DbService) {}

  async overview() {
    const [drafts, recent, [today]] = await Promise.all([
      this.db.query<OutreachEmail>(
        `SELECT ${EMAIL_COLUMNS} FROM outreach_emails o WHERE o.status = 'draft'
         ORDER BY o.domain_verified DESC, o.created_at`,
      ),
      this.db.query<OutreachEmail>(
        `SELECT ${EMAIL_COLUMNS} FROM outreach_emails o WHERE o.status <> 'draft'
         ORDER BY COALESCE(o.sent_at, o.updated_at) DESC LIMIT 20`,
      ),
      this.db.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM outreach_emails WHERE status = 'sent' AND sent_at >= date_trunc('day', now())",
      ),
    ]);
    return { dailyLimit: DAILY_LIMIT, sentToday: today?.n ?? 0, drafts, recent };
  }

  /** You sent it from your mail app: record it, enforcing the daily cap and the 30-day rule. */
  async markSent(id: string): Promise<{ id: string; status: "sent" }> {
    return this.db.transaction(async (tx) => {
      // One lock for all sends, so two quick clicks cannot both slip under the daily cap.
      await tx.query("SELECT pg_advisory_xact_lock(7310004)");
      const { rows } = await tx.query<{ to_email: string; status: string }>(
        "SELECT to_email, status FROM outreach_emails WHERE id = $1 FOR UPDATE",
        [id],
      );
      const email = rows[0];
      if (!email) throw new NotFoundException(`Outreach email ${id} not found`);
      if (email.status !== "draft") throw new ConflictException(`This email is already ${email.status}.`);
      const sentToday = await tx.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM outreach_emails WHERE status = 'sent' AND sent_at >= date_trunc('day', now())",
      );
      if ((sentToday.rows[0]?.n ?? 0) >= DAILY_LIMIT) {
        throw new ConflictException(`You already sent ${DAILY_LIMIT} emails today. Send this one tomorrow.`);
      }
      const recent = await tx.query(
        `SELECT 1 FROM outreach_emails WHERE lower(to_email) = lower($1) AND status = 'sent'
         AND sent_at > now() - make_interval(days => $2)`,
        [email.to_email, RECENT_DAYS],
      );
      if (recent.rowCount) {
        throw new ConflictException(`You emailed ${email.to_email} in the last ${RECENT_DAYS} days. Wait before writing again.`);
      }
      await tx.query("UPDATE outreach_emails SET status = 'sent', sent_at = now(), updated_at = now() WHERE id = $1", [id]);
      return { id, status: "sent" as const };
    });
  }

  async skip(id: string): Promise<{ id: string; status: "skipped" }> {
    const rows = await this.db.query(
      "UPDATE outreach_emails SET status = 'skipped', updated_at = now() WHERE id = $1 AND status = 'draft' RETURNING id",
      [id],
    );
    if (rows.length === 0) throw new ConflictException("Only a draft can be skipped.");
    return { id, status: "skipped" as const };
  }
}
