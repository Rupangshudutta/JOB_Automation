import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import type { Ai } from '../../../src/agents/ai';
import { choiceOf, missingSkills, openQuestions, skillsInRequest, withAnswers, type SkillQuestion } from '../../../src/agents/questions';
import { readJob, readWithoutAi } from '../../../src/agents/read-job';
import { changeResume, ownResume, tailorResume } from '../../../src/agents/tailor';
import type { ApplicationDetail, ApplicationState, ApplicationSummary } from '../../../src/core/applications';
import type { StoredKeywords } from '../../../src/core/profile-data';
import { canImprove, propose } from '../../../src/core/resume-versions';
import { loadSaved } from '../../../src/web/saved';
import { AiSource } from './ai-source';
import { Board } from './board';
import { describeError } from './describe-error';
import { Emails } from './emails';
import { JobsApi } from './jobs-api';
import { ProfileStore } from './profile-store';
import { Setup } from './setup';
import { Spending } from './spending';

/** The resume is approved. The form and the email are next, and neither waits for the other. */
const READY: ReadonlySet<ApplicationState> = new Set(['ready_to_apply', 'filling', 'needs_answers', 'ready_to_submit']);

/** Why Nana is not done with an approved job, and what the person can do about it. */
export interface Wait {
  /** A few words, for the list. */
  short: string;
  text: string;
  help: 'resume' | 'find-jobs' | 'limit' | 'go-on' | 'retry' | 'read' | 'closed' | null;
}

/** A new version of a resume that the person asked for. */
interface Remake {
  /** In their own words, or null to start again from the resume and the answers. */
  request: string | null;
  /** Skills that the request names, and the person has or is learning. */
  also: readonly string[];
}

/**
 * Nana's own work on approved jobs, one job at a time, in this tab.
 *
 * Every finished step is saved before the next one starts. A closed tab therefore loses at most one step, and
 * the next visit goes on from there.
 */
@Injectable({ providedIn: 'root' })
export class Assistant {
  private readonly api = inject(JobsApi);
  private readonly ai = inject(AiSource);
  private readonly board = inject(Board);
  private readonly emails = inject(Emails);
  private readonly setup = inject(Setup);
  private readonly store = inject(ProfileStore);
  private readonly spending = inject(Spending);

  /** What Nana is doing now, for the page, or null. */
  readonly doing = signal<string | null>(null);
  readonly error = signal<string | null>(null);
  /** The person pressed Stop. Nothing starts again until they say so. */
  readonly paused = signal(false);
  /** The job in work now, by its id. */
  private readonly current = signal<string | null>(null);
  /** Nana works in another tab, and this one waits for it. */
  private readonly elsewhere = signal(false);
  private running = false;
  private request: AbortController | null = null;
  /** Jobs that failed on this visit, and why. A reload, or the person, tries them again. */
  private readonly failed = signal<ReadonlyMap<string, string>>(new Map());

  /** Jobs that the person lets go on with Nana's own list of skills, because their AI cannot read them. */
  private readonly withoutAi = new Set<string>();
  /** Jobs that were saved with a shorter list after the AI failed, and that the person wants read again. */
  private readonly rereads = signal<ReadonlySet<string>>(new Set());

  /** Jobs that are still on the company's board, or that the person wants to go on with anyway. Asked once on each visit. */
  private readonly open = new Set<string>();
  /** Jobs that are not on the company's board any more. They wait for the person, and cost no AI tokens. */
  private readonly closed = signal<ReadonlySet<string>>(new Set());

  /** New versions that wait for their turn, by job. Only in this tab: until one is saved, nothing about the job has changed. */
  private readonly remakes = signal<ReadonlyMap<string, Remake>>(new Map());
  private readonly remakeErrors = signal<ReadonlyMap<string, string>>(new Map());
  /** The job with something new that does not move it, so that the page reads it again. */
  readonly remade = signal<{ job: string } | null>(null);

  /** Works through the approved jobs until each one has its resume or waits for the person. Safe to call at any time. */
  async run(): Promise<void> {
    if (this.running || this.halted() || !this.store.profile()) return;
    this.running = true;
    this.error.set(null);
    const work = async (): Promise<void> => {
      for (let job = this.next(); job; job = this.next()) {
        this.current.set(job.id);
        const remake = this.remakes().get(job.id);
        await (remake ? this.remake(job, remake) : this.rereads().has(job.id) ? this.reread(job) : READY.has(job.state) ? this.email(job) : job.read ? this.tailor(job) : this.read(job));
      }
    };
    try {
      await this.alone(work);
    } catch (error) {
      this.error.set(describeError(error));
    } finally {
      this.running = false;
      this.current.set(null);
      this.elsewhere.set(false);
      this.doing.set(null);
    }
  }

  /** With Nana open in two tabs, only one of them works, so that no AI tokens are paid for twice. The other goes on after it. */
  private async alone(work: () => Promise<void>): Promise<void> {
    const locks = navigator.locks as LockManager | null | undefined; // missing in old browsers
    if (!locks) return work();
    const free = await locks.request('nana-work', { ifAvailable: true }, async (lock) => {
      if (lock) await work();
      return lock !== null;
    });
    if (free) return;
    this.elsewhere.set(true);
    await locks.request('nana-work', async () => {
      this.elsewhere.set(false);
      await Promise.all([this.board.load(), this.store.load()]); // the other tab has changed both
      if (this.store.profile()) await work();
    });
  }

  /** What an approved job waits for, or null when Nana has nothing to do with it now. */
  waitsFor(job: Pick<ApplicationSummary, 'id' | 'state' | 'read' | 'company'>): Wait | null {
    if ((job.state !== 'approved' && job.state !== 'tailoring') || !this.store.loaded()) return null;
    if (this.current() === job.id) return { short: 'Nana is working on it', text: this.doing() ?? 'Nana is working on this job.', help: null };
    if (!this.store.profile() && !this.setup.text()) {
      return { short: 'Waiting for your resume', text: 'Nana has no resume to work with yet. Choose it on Find jobs, then come back here.', help: 'find-jobs' };
    }
    if (!this.setup.hasAi()) {
      return { short: 'Waiting for an AI', text: 'Nana needs an AI for this. Set one up in AI settings on Find jobs, then come back here.', help: 'find-jobs' };
    }
    if (!this.store.profile()) {
      return {
        short: 'Waiting for your resume',
        text: "Nana hasn't read your resume yet, so it can't ask you questions or tailor it. Press Read my resume, check what Nana read, and press Save to my account. Nana then goes on by itself.",
        help: 'resume',
      };
    }
    if (this.spending.reached()) return { short: 'Stopped at your limit', text: 'Nana stopped at your limit of AI tokens. Nothing is lost.', help: 'limit' };
    if (this.paused()) return { short: 'Stopped by you', text: 'You stopped Nana.', help: 'go-on' };
    if (this.closed().has(job.id)) {
      return { short: 'May be closed', text: `This job is not on ${job.company}'s job board any more, so it may be closed. Nana stopped before using your AI for it. Open the posting to check.`, help: 'closed' };
    }
    const failure = this.failed().get(job.id);
    if (failure && !job.read) {
      return { short: "Couldn't read it", text: `Nana could not read what this job asks for. ${failure} Read it again, or go on with only the skills on Nana's own list, which can miss some.`, help: 'read' };
    }
    if (failure) return { short: "Didn't work", text: `Nana could not finish this step. ${failure}`, help: 'retry' };
    if (this.elsewhere()) return { short: 'Waiting for another tab', text: 'Nana is working in another tab. This page goes on when that one is done.', help: null };
    return { short: 'Next in line', text: 'Nana takes one job at a time, and this one is waiting for its turn.', help: null };
  }

  /** Tries a job that failed once more. */
  retry(job: Pick<ApplicationSummary, 'id'>): Promise<void> {
    this.forgive(job.id);
    return this.run();
  }

  /** Goes on with a job that the AI cannot read, with a shorter list of skills. */
  goOnWithoutAi(job: Pick<ApplicationSummary, 'id'>): Promise<void> {
    this.withoutAi.add(job.id);
    return this.retry(job);
  }

  /** Goes on with a job that may be closed. */
  goOnAnyway(job: Pick<ApplicationSummary, 'id'>): Promise<void> {
    this.open.add(job.id);
    this.closed.update((all) => new Set([...all].filter((id) => id !== job.id)));
    return this.goOn();
  }

  /** Reads a job again that was once read without the AI. What is saved now stays until that has worked. */
  readAgain(job: Pick<ApplicationSummary, 'id'>): Promise<void> {
    this.rereads.update((all) => new Set(all).add(job.id));
    return this.goOn();
  }
  isReadingAgain(id: string): boolean {
    return this.rereads().has(id);
  }

  /** Stops at once. The job that Nana was working on waits where it was. */
  stop(): void {
    this.paused.set(true);
    this.request?.abort();
  }

  goOn(): Promise<void> {
    this.paused.set(false);
    return this.run();
  }

  /** Makes a new version of a resume, beside the one in use. */
  async improve(job: Pick<ApplicationSummary, 'id'>, remake: Remake): Promise<void> {
    this.remakeErrors.update((all) => without(all, job.id));
    if (!this.setup.hasAi()) {
      this.remakeErrors.update((all) => new Map(all).set(job.id, 'Nana needs an AI for this. Set one up in AI settings on Find jobs, then come back here.'));
      return;
    }
    this.remakes.update((all) => new Map(all).set(job.id, remake));
    await this.goOn();
  }

  /** What happens with the new version of this job's resume, or null when none is being made. */
  improving(id: string): string | null {
    if (!this.remakes().has(id)) return null;
    if (this.current() === id) return this.doing() ?? 'Nana is making a new version.';
    if (this.spending.reached()) return 'Nana stopped at your limit of AI tokens. Your resume is as it was.';
    if (this.paused()) return 'You stopped Nana. Your resume is as it was.';
    return 'Nana makes the new version as soon as it is done with another job.';
  }
  improveError(id: string): string | null {
    return this.remakeErrors().get(id) ?? null;
  }
  /** The person does not want the new version any more. */
  cancelImproving(id: string): void {
    if (this.current() === id) this.request?.abort();
    this.remakes.update((all) => without(all, id));
  }

  /** The skills to ask about for this job. */
  questions(job: ApplicationDetail): SkillQuestion[] {
    const profile = this.store.profile();
    if (!profile || !job.asks) return [];
    return openQuestions(profile.facts, job.asks.keywords, this.store.answers(), this.typedSkills());
  }

  /** Every skill that the resume itself does not show, also the ones with an answer, because an answer can change. */
  missing(job: ApplicationDetail): SkillQuestion[] {
    const profile = this.store.profile();
    return profile && job.asks ? missingSkills(profile.facts, job.asks.keywords, this.typedSkills()) : [];
  }

  /** The skills a request names that the resume itself does not show. */
  named(job: ApplicationDetail, request: string): SkillQuestion[] {
    const profile = this.store.profile();
    return profile && job.asks ? skillsInRequest(request, profile.facts, job.asks.keywords) : [];
  }

  /** The person has this skill or is learning it, so a resume may name it. */
  canUse(key: string): boolean {
    return this.store.answers().some((answer) => answer.key === key && choiceOf(answer) !== 'no');
  }

  private typedSkills(): string[] {
    return (loadSaved()?.fields.skills ?? '').split(',');
  }

  /** After new answers or a new resume: jobs that waited only for those go on. */
  async recheck(): Promise<void> {
    for (const job of this.board.all().filter((item) => item.state === 'questions')) {
      await this.attempt(job, async () => {
        if (!this.questions(await this.api.get(job.id)).length) await this.board.move(job, 'approved');
      });
    }
  }

  /** Stopped by the person, or by their limit of AI tokens. */
  private halted(): boolean {
    return this.paused() || this.spending.reached();
  }

  /** "tailoring" is here too: that job was in work when the page was closed. */
  private next(): ApplicationSummary | undefined {
    if (this.halted()) return undefined;
    const remade = this.board.all().find((job) => this.remakes().has(job.id)); // first, because the person waits for it
    if (remade) return remade;
    const again = this.board.all().find((job) => this.rereads().has(job.id));
    if (again) return again;
    const open = this.board.all().filter((job) => !this.failed().has(job.id) && !this.closed().has(job.id));
    const toTailor = this.setup.hasAi() ? open.find((job) => job.state === 'approved' || job.state === 'tailoring') : undefined;
    return toTailor ?? open.find((job) => READY.has(job.state) && !job.emailChecked);
  }

  /** Asked before the AI is, so that no tokens go into a job that is gone. When nobody can tell, the job goes on. */
  private async isOpen(job: ApplicationSummary): Promise<boolean> {
    if (this.open.has(job.id)) return true;
    if ((await this.api.isListed(job.id)) === false) {
      this.closed.update((all) => new Set(all).add(job.id));
      return false;
    }
    this.open.add(job.id);
    return true;
  }

  private forgive(id: string): void {
    this.failed.update((all) => without(all, id));
  }

  /** Once the resume is approved: someone to write to, and an email that waits for the person. */
  private email(job: ApplicationSummary): Promise<void> {
    return this.attempt(job, async () => {
      const step = `Looking for someone to write to at ${job.company}.`;
      this.doing.set(step);
      const detail = await this.api.get(job.id);
      if (detail.email) return this.board.change(job.id, { emailChecked: true }); // done in another tab
      if (this.paused()) return;
      await this.emails.prepare(detail, this.askAi(step));
    });
  }

  private read(job: ApplicationSummary): Promise<void> {
    return this.attempt(job, async () => {
      const step = `Reading what ${job.company} asks for in "${job.title}".`;
      this.doing.set(step);
      if (!(await this.isOpen(job))) return;
      const detail = await this.api.get(job.id);
      const asks = this.withoutAi.has(job.id) ? readWithoutAi(detail) : await this.askToRead(detail, step);
      if (this.halted()) return; // stopped halfway
      await this.api.saveKeywords(job.id, asks);
      this.board.change(job.id, { read: true });
    });
  }

  private askToRead(job: ApplicationDetail, step: string): Promise<StoredKeywords> {
    const ai = this.askAi(step);
    if (!ai) throw new Error('Set up an AI on Find jobs, then come back here.');
    return readJob(ai, job);
  }

  private async reread(job: ApplicationSummary): Promise<void> {
    try {
      const step = `Reading again what ${job.company} asks for in "${job.title}".`;
      this.doing.set(step);
      const detail = await this.api.get(job.id);
      const asks = await this.askToRead(detail, step);
      if (this.halted()) return;
      await this.api.saveKeywords(job.id, asks);
      if (detail.state === 'questions' && !this.questions({ ...detail, asks }).length) await this.board.move(detail, 'approved');
      this.remade.set({ job: job.id });
    } catch (error) {
      if (this.halted()) return; // it goes on when the person says so
      this.error.set(`${job.title} at ${job.company}: ${describeError(error)}`);
    }
    this.rereads.update((all) => new Set([...all].filter((id) => id !== job.id)));
  }

  private tailor(job: ApplicationSummary): Promise<void> {
    return this.attempt(job, async () => {
      let step = `Tailoring your resume for "${job.title}" at ${job.company}.`;
      this.doing.set(step);
      const detail = await this.api.get(job.id);
      const profile = this.store.profile();
      if (!profile || !detail.asks) return void this.board.change(job.id, { read: false });
      if (this.questions(detail).length) return void (await this.board.move(job, 'questions'));
      if (!(await this.isOpen(job))) return;

      if (this.paused()) return; // stopped before the AI was asked
      const ai = this.askAi(() => step);
      if (!ai) throw new Error('Set up an AI on Find jobs, then come back here.');
      if (job.state !== 'tailoring') await this.board.move(job, 'tailoring');
      const facts = withAnswers(profile.facts, detail.asks.keywords, this.store.answers());
      const result = await tailorResume(ai, facts, detail.asks.keywords, detail, (round, best) => {
        step = `Tailoring your resume for "${job.title}" at ${job.company}: round ${round}, ${best} of 100.`;
        this.doing.set(step);
      });
      const { content, report, before, rounds, tailored, note } = result;
      await this.api.saveResume(job.id, { content, score: report.score, missing: report.missing, before, rounds, tailored, note: note?.slice(0, 2000) ?? null, factsFrom: profile.updatedAt });
      await this.board.move({ id: job.id, state: 'tailoring' }, 'resume_ready');
    });
  }

  private async remake(job: ApplicationSummary, { request, also }: Remake): Promise<void> {
    try {
      let step = `Making a new version of your resume for "${job.title}" at ${job.company}.`;
      this.doing.set(step);
      const detail = await this.api.get(job.id);
      const profile = this.store.profile();
      if (!profile || !detail.resume || !detail.asks || !canImprove(detail.state)) throw new Error(LOCKED);
      if (this.paused()) return;
      const ai = this.askAi(() => step);
      if (!ai) throw new Error('Set up an AI on Find jobs, then come back here.');
      const { keywords } = detail.asks;
      const skills = [...new Set([...(detail.resume.also ?? []), ...also])];
      const facts = withAnswers(profile.facts, keywords, this.store.answers(), skills);
      const onRound = (round: number, best?: number): void => {
        step = `Making a new version of your resume for "${job.title}" at ${job.company}: round ${round}${best === undefined ? '' : `, ${best} of 100`}.`;
        this.doing.set(step);
      };
      // Lines of an older resume cannot be matched with the new one, so then the person's own lines are the start.
      const start = detail.resume.factsFrom === profile.updatedAt ? detail.resume.content : ownResume(facts, keywords, detail.title);
      const { content, report, rounds, tailored, note, ...rest } = request
        ? { ...(await changeResume(ai, facts, keywords, detail, request, start, onRound)), before: detail.resume.before }
        : await tailorResume(ai, facts, keywords, detail, onRound);
      if (this.halted() && !tailored) return;
      const now = await this.api.get(job.id); // the person may have changed a line, or gone on to the form, in the meantime
      if (!now.resume || !canImprove(now.state)) throw new Error(LOCKED);
      const version = { content, score: report.score, missing: report.missing, before: rest.before, rounds, tailored, note: note?.slice(0, 2000) ?? null, factsFrom: profile.updatedAt, request, also: skills, madeAt: Date.now() };
      if (!this.remakes().has(job.id)) return; // cancelled
      await this.api.saveResume(job.id, propose(now.resume, version));
      this.remakes.update((all) => without(all, job.id));
      this.remade.set({ job: job.id });
    } catch (error) {
      if (this.halted() || !this.remakes().has(job.id)) return; // it goes on when the person says so, or they cancelled it
      this.remakes.update((all) => without(all, job.id));
      this.remakeErrors.update((all) => new Map(all).set(job.id, describeError(error)));
    }
  }

  /** The person's AI, with its progress shown behind the step it is for. */
  private askAi(step: string | (() => string)): Ai | null {
    this.request = new AbortController();
    const onProgress = (detail: string): void => this.doing.set(`${typeof step === 'string' ? step : step()} It is ${detail}.`);
    return this.ai.get({ signal: this.request.signal, onProgress });
  }

  private async attempt(job: ApplicationSummary, step: () => Promise<void>): Promise<void> {
    try {
      await step();
    } catch (error) {
      // The person moved the job while Nana was working on it: that is their decision, not a failure.
      if (error instanceof HttpErrorResponse && error.status === 409) return this.board.load();
      if (!this.halted()) {
        const why = describeError(error);
        this.failed.update((all) => new Map(all).set(job.id, why));
        this.error.set(`${job.title} at ${job.company}: ${why}`);
      }
      // Back to where it can start again.
      if (this.board.all().find((item) => item.id === job.id)?.state === 'tailoring') await this.board.move({ id: job.id, state: 'tailoring' }, 'approved').catch(() => undefined);
    }
  }
}

const LOCKED = 'This resume cannot change any more, because the application has gone on. Nothing was changed.';

const without = <Value>(all: ReadonlyMap<string, Value>, id: string): ReadonlyMap<string, Value> => new Map([...all].filter(([key]) => key !== id));
