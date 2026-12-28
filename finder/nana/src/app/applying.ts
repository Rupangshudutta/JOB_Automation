import { Injectable, inject, signal } from '@angular/core';
import { companyKey, decide, detectForm, isForCompany, profileValues, questionKey, type FormField } from '../../../src/agents/form';
import { suggestAnswers } from '../../../src/agents/form-answers';
import { byHandSite, FORM_SITES, RESUME_VALUE } from '../../../src/agents/form-text';
import { withAnswers } from '../../../src/agents/questions';
import { canMove, type ApplicationDetail, type ApplicationState } from '../../../src/core/applications';
import type { StoredField } from '../../../src/core/profile-data';
import type { Answer, FillResult } from '../../../src/extension/messages';
import { toBase64 } from '../../../src/web/base64';
import { pdfName, resumePdf } from '../../../src/web/resume-pdf';
import { AiSource } from './ai-source';
import { Board } from './board';
import { describeError } from './describe-error';
import { Extension } from './extension';
import { safeUrl } from './format';
import { JobsApi } from './jobs-api';
import { ProfileStore } from './profile-store';

/** Answers can bring up new questions, and those new ones again. */
const MAX_PASSES = 4;
/** A page that does not load at all never tells us anything. The extension itself waits 20 seconds for the form. */
const SILENT_MS = 45_000;

/** A form that is open in another tab. */
interface Session {
  job: ApplicationDetail;
  url: string;
  /** Nana knows the form's address and can open it again. Any other form the person has to find. */
  known: boolean;
  passes: number;
  /** By question. Two questions with the same words get a number behind them. */
  fields: Map<string, StoredField>;
  /** Where each question is on the page now. */
  places: Map<string, number>;
}

/** What the person answered on Nana's page for one question. */
export interface GivenAnswer {
  label: string;
  value: string;
  remember: boolean;
}

/** How a job is called on the form's page. */
export const aboutJob = (job: Pick<ApplicationDetail, 'title' | 'company'>): string => `${job.title} at ${job.company}`.slice(0, 160);
const PRESS_AGAIN = "Go to the form and press Nana's button in your browser's toolbar.";

const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

/**
 * Fills employers' forms: the extension opens the form and says what it asks, the rules here decide each answer, and
 * the person is asked about the rest. It ends with a filled form that the person checks and submits.
 */
@Injectable({ providedIn: 'root' })
export class Applying {
  private readonly ai = inject(AiSource);
  private readonly api = inject(JobsApi);
  private readonly board = inject(Board);
  private readonly extension = inject(Extension);
  private readonly store = inject(ProfileStore);
  private readonly sessions = new Map<string, Session>();

  /** What happens with each job's form now, for the page. */
  readonly doing = signal<Readonly<Record<string, string>>>({});
  readonly errors = signal<Readonly<Record<string, string>>>({});

  constructor() {
    this.extension.answers.subscribe((answer) => void this.hear(answer));
  }

  /** The form Nana can fill for this job, or null. */
  formOf(job: Pick<ApplicationDetail, 'applyUrl' | 'url'>): ReturnType<typeof detectForm> {
    return detectForm(job.applyUrl) ?? detectForm(job.url);
  }

  /** Opens the form in a new tab and fills it. `given` are the person's answers so far. */
  async start(job: ApplicationDetail, given: ReadonlyMap<string, string> = confirmedIn(job)): Promise<void> {
    await this.attempt(job.id, async () => {
      const form = this.formOf(job);
      if (!form) return this.openPosting(job);
      if (!(await this.extension.isThere())) throw new Error("Nana's extension did not answer. Install it, or reload this page if you just did.");
      this.say(job.id, `Opening the form on ${FORM_SITES[form.site]}.`);
      await this.moveTo(job.id, 'filling');
      const session = this.begin(job, form.url, true, given);
      this.extension.send({ type: 'open', job: job.id, url: form.url, about: aboutJob(job) });
      setTimeout(() => {
        if (this.sessions.get(job.id) !== session || session.places.size) return;
        void this.hear({ type: 'problem', job: job.id, reason: "The form did not load. Look at the tab that opened, and check that the extension may work on that site." });
      }, SILENT_MS);
    });
  }

  /** Nana does not know where the form is. The person goes there from the posting and presses Nana's button on it. */
  private async openPosting(job: ApplicationDetail): Promise<void> {
    const url = safeUrl(job.applyUrl);
    if (!url?.startsWith('https:') || byHandSite(url)) throw new Error('Nana cannot open this posting. Open it yourself with the link below.');
    if (!(await this.extension.isThere()) || this.extension.old()) throw new Error("Nana's extension did not answer, or it is an older one. Install the new one, and reload this page.");
    this.extension.send({ type: 'open', job: job.id, url, about: aboutJob(job) });
  }

  /** Tells the extension which job its button is for. */
  look(job: ApplicationDetail): void {
    this.extension.send({ type: 'current', job: job.id, about: aboutJob(job) });
  }

  private begin(job: ApplicationDetail, url: string, known: boolean, given: ReadonlyMap<string, string>): Session {
    const fields = new Map([...given].map(([label, value]) => [questionKey(label), answered(label, value)]));
    const session: Session = { job, url, known, passes: 0, fields, places: new Map() };
    this.sessions.set(job.id, session);
    return session;
  }

  /** The button was pressed on a form that this page did not open, or opened before it was reloaded. */
  private async adopt(id: string): Promise<Session> {
    const job = await this.api.get(id);
    if (job.state !== 'filling' && !canMove(job.state, 'filling')) {
      const reason = `Approve the resume for ${aboutJob(job)} first. Then press the button on the form again.`;
      this.extension.send({ type: 'say', job: id, text: `${reason[0]!.toLowerCase()}${reason.slice(1)}`, back: true });
      throw new Error(reason);
    }
    return this.begin(job, this.formOf(job)?.url ?? job.applyUrl, false, confirmedIn(job));
  }

  /** The person answered what Nana could not. */
  async answer(job: ApplicationDetail, answers: readonly GivenAnswer[]): Promise<void> {
    await this.attempt(job.id, async () => {
      const keep = answers.filter((item) => item.remember);
      if (keep.length) {
        await this.store.saveFormAnswers(
          keep.map(({ label, value }) => ({ key: questionKey(label), company: isForCompany(label, job.company) ? companyKey(job.company) : '', question: label, answer: value })),
        );
      }
      const given = new Map([...confirmedIn(job), ...answers.map((item) => [item.label, item.value] as const)]);
      const session = this.sessions.get(job.id) ?? (this.formOf(job) ? null : this.begin(job, job.form?.url ?? job.applyUrl, false, given));
      if (!session) return this.start(job, given); // the page was reloaded since
      for (const [key, field] of session.fields) {
        if (field.action !== 'ask') continue;
        const value = given.get(field.label);
        const { kind, options, required } = field;
        session.fields.set(key, value ? { ...answered(field.label, value), kind, options, required } : { ...field, action: 'blank' });
      }
      await this.moveTo(job.id, 'filling');
      if (!session.places.size) return this.askForButton(session); // the page was reloaded since
      session.passes = 0;
      await this.fill(session);
    });
  }

  /** The form is not where it was, and only the person can go there. Their answers are kept until then. */
  private async askForButton(session: Session): Promise<never> {
    const fields = [...session.fields.values()];
    await this.api.saveForm(session.job.id, { url: session.url, fields: fields.slice(0, 120) });
    throw new Error(`The form's page was closed, or shows something else now. ${PRESS_AGAIN} Your answers are kept.`);
  }

  show(job: string): void {
    this.extension.send({ type: 'show', job });
  }

  private async hear(answer: Answer): Promise<void> {
    if (answer.type === 'hello') return;
    if (!this.sessions.has(answer.job) && answer.type !== 'fields' && answer.type !== 'problem') return;
    await this.attempt(answer.job, async () => {
      if (answer.type === 'problem') throw new Error(answer.reason);
      const session = this.sessions.get(answer.job) ?? (await this.adopt(answer.job));
      if (answer.type === 'closed') {
        const waiting = [...session.fields.values()].filter((field) => field.confirmed && field.ok === null);
        if (!session.known) return this.askForButton(session);
        this.sessions.delete(answer.job);
        // Answers are waiting to go in, so the form is opened again for them.
        if (waiting.length && session.places.size) return this.start(session.job, new Map([...session.fields.values()].filter((field) => field.confirmed).map((field) => [field.label, field.value!])));
        throw new Error('The tab with the form was closed. Nana opens it again when you go on.');
      }
      if (answer.type === 'filled') this.note(session, answer.results);
      else {
        // Also the next page of a long form, or a page that lost what was in it.
        await this.moveTo(answer.job, 'filling');
        session.passes = 0;
        this.forget(session, answer.fields);
      }
      this.read(session, answer.fields);
      await this.fill(session);
    });
  }

  /** What Nana filled in earlier and is not on the page any more has to go in again. */
  private forget(session: Session, fields: readonly FormField[]): void {
    const empty = new Set(fields.filter((field) => !field.has).map((field) => questionKey(field.label)));
    for (const [key, field] of session.fields) if (field.action === 'fill' && field.ok !== null && empty.has(questionKey(field.label))) session.fields.set(key, { ...field, ok: null, detail: '' });
  }

  /** Decides every question that is new on the page. */
  private read(session: Session, fields: readonly FormField[]): void {
    const { job } = session;
    const facts = this.store.profile()?.facts;
    if (!facts) throw new Error('Nana does not know your resume yet.');
    const known = {
      profile: profileValues(facts),
      saved: this.store.formAnswers(),
      company: job.company,
      confirmed: new Map([...session.fields.values()].filter((field) => field.confirmed).map((field) => [questionKey(field.label), field.value!])),
      now: Date.now(),
    };
    session.places.clear();
    const seen = new Map<string, number>();
    for (const field of fields) {
      const question = questionKey(field.label);
      const before = seen.get(question) ?? 0;
      seen.set(question, before + 1);
      const key = before ? `${question}#${before + 1}` : question;
      session.places.set(key, field.index);
      const stored = session.fields.get(key);
      if (stored && !(stored.confirmed && stored.ok === null)) continue; // decided in an earlier round
      if (field.has) continue; // the site or the person filled it in
      const { action, value, reason, suggestion } = decide(field, known);
      const { label, kind, required, options } = field;
      session.fields.set(key, { label, kind, required, options, action, value, reason, suggestion, confirmed: known.confirmed.has(question) && action === 'fill', ok: null, detail: '' });
    }
  }

  private note(session: Session, results: readonly FillResult[]): void {
    for (const { label, ok, detail } of results) {
      // The first one with these words that was still waiting for its result.
      const found = [...session.fields].find(([, field]) => field.label === label && field.action === 'fill' && field.ok === null);
      if (found) session.fields.set(found[0], { ...found[1], ok, detail });
    }
  }

  /** Puts in what is decided. When nothing is left to put in, asks the person, or hands the form over to them. */
  private async fill(session: Session): Promise<void> {
    const { job } = session;
    const ready = [...session.fields].flatMap(([key, field]) => {
      const index = session.places.get(key);
      return field.action === 'fill' && field.ok === null && field.value !== null && index !== undefined ? [{ index, value: field.value }] : [];
    });
    if (ready.length && session.passes < MAX_PASSES) {
      session.passes += 1;
      this.say(job.id, `Filling in ${plural(ready.length, 'field')}. Leave the form's tab open.`);
      const contact = this.store.profile()?.facts.contact;
      const withFile = ready.some((item) => item.value === RESUME_VALUE) && job.resume && contact;
      const resume = withFile ? { name: pdfName(contact, job.company, job.title), base64: toBase64(await resumePdf(job.resume!.content, contact)) } : null;
      this.extension.send({ type: 'fill', job: job.id, values: ready, resume });
      return;
    }
    await this.finish(session);
  }

  private async finish(session: Session): Promise<void> {
    const { job } = session;
    // Answers from an earlier time to questions that this form no longer has.
    for (const [key, field] of session.fields) if (field.ok === null && !session.places.has(key)) session.fields.delete(key);
    const asks = [...session.fields].filter(([, field]) => field.action === 'ask');
    const open = asks.filter(([, field]) => !field.suggestion);
    if (open.length) {
      this.say(job.id, 'Looking for answers in your resume.');
      await this.suggest(session, asks);
    }
    const all = [...session.fields.values()];
    // Long lists of options are only needed for what the person still has to choose.
    await this.api.saveForm(job.id, { url: session.url, fields: all.map((field) => (field.action === 'ask' ? field : { ...field, options: [] })).slice(0, 120) });
    session.job = { ...job, form: { url: session.url, fields: all } };

    const filled = all.filter((field) => field.ok).length;
    const byHand = all.filter((field) => field.ok === false || (field.action === 'leave' && field.required)).map((field) => `"${field.label.slice(0, 60)}"`);
    this.say(job.id, null);
    if (asks.length) {
      this.extension.send({ type: 'say', job: job.id, text: `filled ${plural(filled, 'field')} and has ${plural(asks.length, 'question')} for you.`, back: true });
      await this.moveTo(job.id, 'needs_answers');
    } else {
      const rest = byHand.length ? ` Left for you: ${byHand.slice(0, 5).join(', ')}.` : '';
      this.extension.send({ type: 'say', job: job.id, text: `filled ${plural(filled, 'field')}.${rest} Check everything${session.known ? ', tick what you agree to, and press Submit yourself.' : ' and tick what you agree to. If there is a next page, go there and press the button again. You press Submit yourself.'} Then tell Nana.`, back: true });
      await this.moveTo(job.id, 'ready_to_submit');
    }
  }

  /** Suggestions only help. Without an AI, or when it fails, the person answers without them. */
  private async suggest(session: Session, asks: readonly (readonly [string, StoredField])[]): Promise<void> {
    const { job } = session;
    const facts = withAnswers(this.store.profile()!.facts, job.asks?.keywords ?? [], this.store.answers());
    const questions = asks.map(([, field]) => ({ field: { ...field, index: 0 }, decision: { action: 'ask' as const, value: null, reason: field.reason, suggestion: field.suggestion } }));
    let answers = await suggestAnswers(null, questions, job, facts, this.store.formAnswers());
    try {
      answers = await suggestAnswers(this.ai.get(), answers, job, facts, this.store.formAnswers());
    } catch (error) {
      this.fail(job.id, `Your AI could not suggest answers: ${describeError(error)}`);
    }
    answers.forEach(({ decision }, index) => {
      const [key, field] = asks[index]!;
      session.fields.set(key, { ...field, suggestion: decision.suggestion, reason: decision.reason });
    });
  }

  private async moveTo(id: string, to: ApplicationState): Promise<void> {
    const state = this.board.all().find((item) => item.id === id)?.state;
    if (state && state !== to) await this.board.move({ id, state }, to);
  }

  private async attempt(id: string, step: () => Promise<void>): Promise<void> {
    this.fail(id, null);
    try {
      await step();
    } catch (error) {
      this.say(id, null);
      this.fail(id, describeError(error));
      this.sessions.delete(id);
      const state = this.board.all().find((item) => item.id === id)?.state;
      if (state === 'filling') await this.moveTo(id, 'ready_to_apply').catch(() => undefined);
    }
  }

  private say(id: string, text: string | null): void {
    this.doing.update(({ [id]: _old, ...others }) => (text ? { ...others, [id]: text } : others));
  }
  private fail(id: string, text: string | null): void {
    this.errors.update(({ [id]: _old, ...others }) => (text ? { ...others, [id]: text } : others));
  }
}

const answered = (label: string, value: string): StoredField => ({
  label, kind: 'text', required: true, options: [], action: 'fill', value, suggestion: null, reason: 'your answer for this job', confirmed: true, ok: null, detail: '',
});

/** What the person answered for this job earlier. */
const confirmedIn = (job: ApplicationDetail): Map<string, string> => new Map((job.form?.fields ?? []).flatMap((field) => (field.confirmed && field.value !== null ? [[field.label, field.value] as const] : [])));
