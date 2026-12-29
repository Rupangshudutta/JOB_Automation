/**
 * One signed-in person and their data.
 *
 * This is the only file that reads or writes personal tables. A `Person` exists only for a valid session, and every
 * statement here uses its id, so a route cannot ask for someone else's rows even by mistake.
 */
import { canMove, SOURCES_NOT_IN_NANA, type AddJobs, type AddResult, type ApplicationDetail, type ApplicationState, type ApplicationSummary, type SavedFit } from "../../core/applications";
import { openingKey } from "../../core/dedupe";
import type { PastedJob } from "../../core/pasted";
import type { AboutMe, SaveProfile, StoredEmail, StoredForm, StoredKeywords, StoredResume, WrittenEmail } from "../../core/profile-data";
import { sha256Hex } from "../../core/text";
import type { SavedAnswer } from "../../agents/form";
import { choiceOf, type Choice, type SkillAnswer } from "../../agents/questions";
import type { GoogleAccount } from "./google";

const DAY_MS = 86_400_000;
const SESSION_MS = 30 * DAY_MS;

/** Every table with a person's data, and the columns they get when they download it. Children come before parents. */
export const PERSONAL_TABLES: Readonly<Record<string, string>> = {
  application_data: "application_id, kind, data, updated_at",
  application_events: "application_id, number, at, from_state, to_state",
  applications:
    "id, state, score, matched, missing, title, company, location, work_mode, source, credit_label, credit_url, url, apply_url, experience_min, posted_at, description, added_at, updated_at",
  skill_answers: "skill, has, detail, updated_at",
  form_answers: "question, company, answer, updated_at",
  profiles: "facts, updated_at",
  sessions: "created_at, seen_at, expires_at",
};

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
  read: number;
  email_checked: number;
}
/** What Nana works out for one application. */
export interface ApplicationData {
  keywords: StoredKeywords;
  resume: StoredResume;
  form: StoredForm;
  email: StoredEmail;
}
const SUMMARY_COLUMNS =
  "id, state, score, matched, missing, title, company, location, work_mode, source, credit_label, credit_url, url, apply_url, experience_min, posted_at, added_at, updated_at, " +
  ([["keywords", "read"], ["email", "email_checked"]] as const)
    .map(([kind, name]) => `EXISTS (SELECT 1 FROM application_data d WHERE d.user_id = applications.user_id AND d.application_id = applications.id AND d.kind = '${kind}') AS ${name}`)
    .join(", ");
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
  read: row.read === 1,
  emailChecked: row.email_checked === 1,
});

/** How `skill_answers.has` is stored. */
const HAS = { no: 0, yes: 1, learning: 2 } as const satisfies Record<Choice, number>;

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
    const [found, events, data] = await this.db.batch<Record<string, unknown>>([
      this.db.prepare(`SELECT ${SUMMARY_COLUMNS}, description FROM applications WHERE user_id = ? AND id = ?`).bind(this.id, id),
      this.db.prepare("SELECT at, from_state, to_state FROM application_events WHERE user_id = ? AND application_id = ? ORDER BY number").bind(this.id, id),
      this.db.prepare("SELECT kind, data FROM application_data WHERE user_id = ? AND application_id = ?").bind(this.id, id),
    ]);
    const row = found!.results[0] as unknown as (ApplicationRow & { description: string }) | undefined;
    if (!row) return null;
    const dataOf = <Kind extends keyof ApplicationData>(kind: Kind): ApplicationData[Kind] | null => {
      const stored = data!.results.find((item) => item.kind === kind);
      return stored ? (JSON.parse(stored.data as string) as ApplicationData[Kind]) : null;
    };
    const moves = events!.results as unknown as { at: number; from_state: ApplicationState; to_state: ApplicationState }[];
    return {
      ...toSummary(row),
      description: row.description,
      asks: dataOf("keywords"),
      resume: dataOf("resume"),
      form: dataOf("form"),
      email: dataOf("email"),
      history: [{ at: row.added_at, from: null, to: "review" }, ...moves.map((move) => ({ at: move.at, from: move.from_state, to: move.to_state }))],
    };
  }

  /** Copies postings into the review list. An opening that is already in any list, or was rejected, stays as it is. */
  async addJobs({ jobs }: AddJobs, now: number): Promise<AddResult> {
    const ids = [...new Set(jobs.map((job) => job.id))];
    const postings = await this.db
      .prepare(`SELECT id, company, title FROM jobs WHERE id IN (${ids.map(() => "?").join(", ")}) AND source NOT IN (${SOURCES_NOT_IN_NANA.map(() => "?").join(", ")})`)
      .bind(...ids, ...SOURCES_NOT_IN_NANA)
      .all<{ id: string; company: string; title: string }>();
    const opening = new Map(await Promise.all(postings.results.map(async (row) => [row.id, (await sha256Hex(openingKey(row))).slice(0, 32)] as const)));

    const inserts = jobs.flatMap((job) => {
      const id = opening.get(job.id);
      if (!id) return []; // the posting closed since the search, or its source may not be shown here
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
    const results = inserts.length ? await this.db.batch(inserts) : [];
    const added = results.filter((result) => result.meta.changes > 0).length;
    return { added, known: results.length - added };
  }

  /** Puts a posting that the person pasted in their review list. It goes to nobody else, and not into the search. */
  async addPasted({ title, company, location, url, description, workMode, experienceMin, fit }: PastedJob, now: number): Promise<{ id: string; added: boolean }> {
    const id = (await sha256Hex(openingKey({ title, company }))).slice(0, 32);
    const { hostname, origin } = new URL(url);
    const { meta } = await this.db
      .prepare(
        `INSERT INTO applications (user_id, id, score, matched, missing, title, company, location, work_mode, source, credit_label, credit_url, url, apply_url,
           experience_min, posted_at, description, added_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'pasted', ?10, ?11, ?12, ?12, ?13, NULL, ?14, ?15, ?15)
         ON CONFLICT (user_id, id) DO NOTHING`,
      )
      .bind(this.id, id, fit.score, JSON.stringify(fit.matched), JSON.stringify(fit.missing), title, company, location, workMode, hostname.replace(/^www\./, ""), origin, url, experienceMin, description, now)
      .run();
    return { id, added: meta.changes > 0 };
  }

  /** Replaces how well a job fits. False when the job is not theirs. */
  async saveFit(id: string, { score, matched, missing }: SavedFit): Promise<boolean> {
    const { meta } = await this.db
      .prepare("UPDATE applications SET score = ?, matched = ?, missing = ? WHERE user_id = ? AND id = ?")
      .bind(score, JSON.stringify(matched), JSON.stringify(missing), this.id, id)
      .run();
    return meta.changes > 0;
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

  // ── what Nana knows about the person ───────────────────────────────────────

  async about(): Promise<AboutMe> {
    const [profiles, answers, formAnswers, emails] = await this.db.batch<Record<string, unknown>>([
      this.db.prepare("SELECT facts, source, updated_at FROM profiles WHERE user_id = ?").bind(this.id),
      this.db.prepare("SELECT key, skill, has, detail FROM skill_answers WHERE user_id = ? ORDER BY skill COLLATE NOCASE").bind(this.id),
      this.db.prepare("SELECT key, company, question, answer, updated_at AS updatedAt FROM form_answers WHERE user_id = ? ORDER BY question COLLATE NOCASE").bind(this.id),
      this.db
        .prepare(
          `SELECT a.id AS application, a.title, json_extract(d.data, '$.to') AS "to", COALESCE(json_extract(d.data, '$.handedOver.at'), json_extract(d.data, '$.writtenAt')) AS at
           FROM application_data d JOIN applications a ON a.user_id = d.user_id AND a.id = d.application_id
           WHERE d.user_id = ? AND d.kind = 'email' AND json_extract(d.data, '$.body') <> '' AND json_extract(d.data, '$.to') <> '' ORDER BY at DESC`,
        )
        .bind(this.id),
    ]);
    const profile = profiles!.results[0] as { facts: string; source: string; updated_at: number } | undefined;
    return {
      profile: profile ? { facts: { ...JSON.parse(profile.facts), confirmed: [] }, source: profile.source, updatedAt: profile.updated_at } : null,
      answers: (answers!.results as unknown as (Omit<SkillAnswer, "has"> & { has: number })[]).map(({ has, ...answer }) => ({ ...answer, has: has === HAS.yes, ...(has === HAS.learning && { learning: true }) })),
      formAnswers: formAnswers!.results as unknown as SavedAnswer[],
      emails: emails!.results as unknown as WrittenEmail[],
    };
  }

  async saveProfile({ facts, source }: SaveProfile, now: number): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO profiles (user_id, facts, source, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET facts = excluded.facts, source = excluded.source, updated_at = excluded.updated_at`,
      )
      .bind(this.id, JSON.stringify(facts), source, now)
      .run();
  }

  async saveAnswers(answers: readonly SkillAnswer[], now: number): Promise<void> {
    await this.db.batch(
      answers.map(({ key, skill, detail, ...answer }) =>
        this.db
          .prepare(
            `INSERT INTO skill_answers (user_id, key, skill, has, detail, updated_at) VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT (user_id, key) DO UPDATE SET skill = excluded.skill, has = excluded.has, detail = excluded.detail, updated_at = excluded.updated_at`,
          )
          .bind(this.id, key, skill, HAS[choiceOf(answer)], detail || null, now),
      ),
    );
  }

  async forgetAnswer(key: string): Promise<void> {
    await this.db.prepare("DELETE FROM skill_answers WHERE user_id = ? AND key = ?").bind(this.id, key).run();
  }

  async saveFormAnswers(answers: readonly Omit<SavedAnswer, "updatedAt">[], now: number): Promise<void> {
    await this.db.batch(
      answers.map(({ key, company, question, answer }) =>
        this.db
          .prepare(
            `INSERT INTO form_answers (user_id, key, company, question, answer, updated_at) VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT (user_id, key, company) DO UPDATE SET question = excluded.question, answer = excluded.answer, updated_at = excluded.updated_at`,
          )
          .bind(this.id, key, company, question, answer, now),
      ),
    );
  }

  async forgetFormAnswer({ key, company }: Pick<SavedAnswer, "key" | "company">): Promise<void> {
    await this.db.prepare("DELETE FROM form_answers WHERE user_id = ? AND key = ? AND company = ?").bind(this.id, key, company).run();
  }

  /** Keeps something for one of this person's jobs. False when the job is not theirs. */
  async saveData<Kind extends keyof ApplicationData>(id: string, kind: Kind, data: ApplicationData[Kind], now: number): Promise<boolean> {
    const { meta } = await this.db
      .prepare(
        `INSERT INTO application_data (user_id, application_id, kind, data, updated_at)
         SELECT user_id, id, ?3, ?4, ?5 FROM applications WHERE user_id = ?1 AND id = ?2
         ON CONFLICT (user_id, application_id, kind) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
      )
      .bind(this.id, id, kind, JSON.stringify(data), now)
      .run();
    return meta.changes > 0;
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
