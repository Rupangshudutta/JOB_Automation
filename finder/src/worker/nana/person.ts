/**
 * One signed-in person and their data.
 *
 * This is the only file that reads or writes personal tables. A `Person` exists only for a valid session, and every
 * statement here uses its id, so a route cannot ask for someone else's rows even by mistake.
 */
import { canMove, type AddJobs, type AddResult, type ApplicationDetail, type ApplicationState, type ApplicationSummary } from "../../core/applications";
import { openingKey } from "../../core/dedupe";
import { sha256Hex } from "../../core/text";
import type { GoogleAccount } from "./google";

const DAY_MS = 86_400_000;
const SESSION_MS = 30 * DAY_MS;

/** Every table with a person's data, and the columns they get when they download it. Children come before parents. */
export const PERSONAL_TABLES: Readonly<Record<string, string>> = {
  application_events: "application_id, number, at, from_state, to_state",
  applications:
    "id, state, score, matched, missing, title, company, location, work_mode, source, credit_label, credit_url, url, apply_url, experience_min, posted_at, description, added_at, updated_at",
  sessions: "created_at, seen_at, expires_at",
};

/** Room for everyone in one free database: about 10 KB a job. */
const MAX_APPLICATIONS = 1000;
const MAX_NEW_PER_DAY = 150;

interface ApplicationRow {
  id: string;
  state: ApplicationState;
  score: number;
  matched: string;
  missing: string;
  title: string;
  company: string;
  location: string | null;
  work_mode: string;
  source: string;
  credit_label: string;
  credit_url: string;
  url: string;
  apply_url: string;
  experience_min: number | null;
  posted_at: number | null;
  added_at: number;
  updated_at: number;
}
const SUMMARY_COLUMNS =
  "id, state, score, matched, missing, title, company, location, work_mode, source, credit_label, credit_url, url, apply_url, experience_min, posted_at, added_at, updated_at";
const toSummary = (row: ApplicationRow): ApplicationSummary => ({
  id: row.id,
  state: row.state,
  title: row.title,
  company: row.company,
  location: row.location,
  workMode: row.work_mode,
  source: row.source,
  credit: { label: row.credit_label, url: row.credit_url },
  url: row.url,
  applyUrl: row.apply_url,
  score: row.score,
  matched: JSON.parse(row.matched) as string[],
  missing: JSON.parse(row.missing) as string[],
  experienceMin: row.experience_min,
  postedAt: row.posted_at,
  addedAt: row.added_at,
  updatedAt: row.updated_at,
});

/** A limit of this person's account. The message is safe to show. */
export class LimitError extends Error {}

const randomHex = (bytes: number): string => [...crypto.getRandomValues(new Uint8Array(bytes))].map((byte) => byte.toString(16).padStart(2, "0")).join("");

export interface Session {
  person: Person;
  /** True when the cookie should be sent again with a later end. */
  renewed: boolean;
}

export class Person {
  private constructor(
    private readonly db: D1Database,
    private readonly id: string,
    readonly email: string,
    readonly name: string,
  ) {}

  /** Signs an account in, making the person on their first visit. Returns the cookie's value, which is stored nowhere. */
  static async signIn(db: D1Database, account: GoogleAccount, now: number): Promise<{ token: string; person: Person }> {
    const user = await db
      .prepare(
        `INSERT INTO users (id, google_sub, email, name, created_at, last_seen_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)
         ON CONFLICT (google_sub) DO UPDATE SET email = excluded.email, name = excluded.name, last_seen_at = excluded.last_seen_at
         RETURNING id`,
      )
      .bind(randomHex(16), account.sub, account.email, account.name, now)
      .first<{ id: string }>();
    const token = randomHex(32);
    await db.batch([
      db.prepare("DELETE FROM sessions WHERE user_id = ? AND expires_at < ?").bind(user!.id, now),
      db.prepare("INSERT INTO sessions (token_hash, user_id, created_at, seen_at, expires_at) VALUES (?1, ?2, ?3, ?3, ?4)").bind(await sha256Hex(token), user!.id, now, now + SESSION_MS),
    ]);
    return { token, person: new Person(db, user!.id, account.email, account.name) };
  }

  /** The person this cookie belongs to, or null. A session that is used stays open; one left alone ends after 30 days. */
  static async fromToken(db: D1Database, token: string, now: number): Promise<Session | null> {
    const hash = await sha256Hex(token);
    const row = await db
      .prepare(
        `SELECT s.user_id, s.seen_at, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ?`,
      )
      .bind(hash, now)
      .first<{ user_id: string; seen_at: number; email: string; name: string }>();
    if (!row) return null;
    // Once a day is enough, because every write counts toward the free plan's daily limit.
    const renewed = now - row.seen_at > DAY_MS;
    if (renewed) {
      await db.batch([
        db.prepare("UPDATE sessions SET seen_at = ?, expires_at = ? WHERE token_hash = ?").bind(now, now + SESSION_MS, hash),
        db.prepare("UPDATE users SET last_seen_at = ? WHERE id = ?").bind(now, row.user_id),
      ]);
    }
    return { person: new Person(db, row.user_id, row.email, row.name), renewed };
  }

  static async signOut(db: D1Database, token: string): Promise<void> {
    await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256Hex(token)).run();
  }

  // ── applications ───────────────────────────────────────────────────────────

  /** Every application, best match first. All states: the screen sorts them into lists, so none can go missing here. */
  async applications(): Promise<ApplicationSummary[]> {
    const { results } = await this.db
      .prepare(`SELECT ${SUMMARY_COLUMNS} FROM applications WHERE user_id = ? ORDER BY score DESC, added_at DESC, id`)
      .bind(this.id)
      .all<ApplicationRow>();
    return results.map(toSummary);
  }

  async application(id: string): Promise<ApplicationDetail | null> {
    const [found, events] = await this.db.batch<Record<string, unknown>>([
      this.db.prepare(`SELECT ${SUMMARY_COLUMNS}, description FROM applications WHERE user_id = ? AND id = ?`).bind(this.id, id),
      this.db.prepare("SELECT at, from_state, to_state FROM application_events WHERE user_id = ? AND application_id = ? ORDER BY number").bind(this.id, id),
    ]);
    const row = found!.results[0] as unknown as (ApplicationRow & { description: string }) | undefined;
    if (!row) return null;
    const moves = events!.results as unknown as { at: number; from_state: ApplicationState; to_state: ApplicationState }[];
    return {
      ...toSummary(row),
      description: row.description,
      history: [{ at: row.added_at, from: null, to: "review" }, ...moves.map((move) => ({ at: move.at, from: move.from_state, to: move.to_state }))],
    };
  }

  /** Copies postings into the review list. An opening that is already in any list, or was rejected, stays as it is. */
  async addJobs({ jobs }: AddJobs, now: number): Promise<AddResult> {
    const count = await this.db
      .prepare("SELECT COUNT(*) AS total, COUNT(CASE WHEN added_at > ? THEN 1 END) AS today FROM applications WHERE user_id = ?")
      .bind(now - DAY_MS, this.id)
      .first<{ total: number; today: number }>();
    const room = Math.min(MAX_APPLICATIONS - count!.total, MAX_NEW_PER_DAY - count!.today);
    if (room <= 0) {
      throw new LimitError(
        count!.total >= MAX_APPLICATIONS ? `Your lists hold ${MAX_APPLICATIONS} jobs, which is the most for one account.` : `You have added ${MAX_NEW_PER_DAY} jobs in the last 24 hours. Come back tomorrow for more.`,
      );
    }

    const ids = [...new Set(jobs.map((job) => job.id))];
    const postings = await this.db
      .prepare(`SELECT id, company, title FROM jobs WHERE id IN (${ids.map(() => "?").join(", ")})`)
      .bind(...ids)
      .all<{ id: string; company: string; title: string }>();
    const opening = new Map(await Promise.all(postings.results.map(async (row) => [row.id, (await sha256Hex(openingKey(row))).slice(0, 32)] as const)));

    const inserts = jobs.flatMap((job) => {
      const id = opening.get(job.id);
      if (!id) return []; // the posting closed between the search and now
      return this.db
        .prepare(
          `INSERT INTO applications (user_id, id, score, matched, missing, title, company, location, work_mode, source, credit_label, credit_url, url, apply_url,
             experience_min, posted_at, description, added_at, updated_at)
           SELECT ?1, ?2, ?3, ?4, ?5, title, company, location, work_mode, source, credit_label, credit_url, url, apply_url, experience_min, posted_at, description, ?6, ?6
           FROM jobs WHERE id = ?7
           ON CONFLICT (user_id, id) DO NOTHING`,
        )
        .bind(this.id, id, job.score, JSON.stringify(job.matched), JSON.stringify(job.missing), now, job.id);
    });
    const results = inserts.length ? await this.db.batch(inserts.slice(0, room)) : [];
    const added = results.filter((result) => result.meta.changes > 0).length;
    return { added, known: results.length - added };
  }

  /**
   * Moves an application on, only from the state the screen showed. Two open tabs can therefore not undo each other.
   * Returns the state it is in now, or null when there is no such application.
   */
  async move(id: string, from: ApplicationState, to: ApplicationState, now: number): Promise<{ moved: boolean; state: ApplicationState } | null> {
    if (canMove(from, to)) {
      const [, update] = await this.db.batch([
        // First, while the old state is still there to check against.
        this.db
          .prepare(
            `INSERT INTO application_events (user_id, application_id, number, at, from_state, to_state)
             SELECT ?1, ?2, (SELECT COUNT(*) + 1 FROM application_events WHERE user_id = ?1 AND application_id = ?2), ?3, ?4, ?5
             FROM applications WHERE user_id = ?1 AND id = ?2 AND state = ?4`,
          )
          .bind(this.id, id, now, from, to),
        this.db.prepare("UPDATE applications SET state = ?, updated_at = ? WHERE user_id = ? AND id = ? AND state = ?").bind(to, now, this.id, id, from),
      ]);
      if (update!.meta.changes > 0) return { moved: true, state: to };
    }
    const row = await this.db.prepare("SELECT state FROM applications WHERE user_id = ? AND id = ?").bind(this.id, id).first<{ state: ApplicationState }>();
    return row ? { moved: false, state: row.state } : null;
  }

  // ── the account ────────────────────────────────────────────────────────────

  /** Everything stored about this person, for them to keep. */
  async export(): Promise<Record<string, unknown>> {
    const names = Object.keys(PERSONAL_TABLES);
    const [users, ...tables] = await this.db.batch<Record<string, unknown>>([
      this.db.prepare("SELECT email, name, created_at, last_seen_at FROM users WHERE id = ?").bind(this.id),
      ...names.map((name) => this.db.prepare(`SELECT ${PERSONAL_TABLES[name]} FROM ${name} WHERE user_id = ?`).bind(this.id)),
    ]);
    return { account: users!.results[0] ?? null, ...Object.fromEntries(names.map((name, index) => [name, tables[index]!.results])) };
  }

  /** Deletes the person and every row of theirs, all together or not at all. */
  async deleteAccount(): Promise<void> {
    await this.db.batch([
      ...Object.keys(PERSONAL_TABLES).map((name) => this.db.prepare(`DELETE FROM ${name} WHERE user_id = ?`).bind(this.id)),
      this.db.prepare("DELETE FROM users WHERE id = ?").bind(this.id),
    ]);
  }
}
