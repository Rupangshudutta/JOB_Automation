import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import type { Ai } from '../../../src/agents/ai';
import { openQuestions, withAnswers, type SkillQuestion } from '../../../src/agents/questions';
import { readJob } from '../../../src/agents/read-job';
import { tailorResume } from '../../../src/agents/tailor';
import type { ApplicationDetail, ApplicationState, ApplicationSummary } from '../../../src/core/applications';
import { loadSaved } from '../../../src/web/saved';
import { AiSource } from './ai-source';
import { Board } from './board';
import { describeError } from './describe-error';
import { Emails } from './emails';
import { JobsApi } from './jobs-api';
import { ProfileStore } from './profile-store';
import { Spending } from './spending';

/** The resume is approved. The form and the email are next, and neither waits for the other. */
const READY: ReadonlySet<ApplicationState> = new Set(['ready_to_apply', 'filling', 'needs_answers', 'ready_to_submit']);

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
  private readonly store = inject(ProfileStore);
  private readonly spending = inject(Spending);

  /** What Nana is doing now, for the page, or null. */
  readonly doing = signal<string | null>(null);
  readonly error = signal<string | null>(null);
  /** The person pressed Stop. Nothing starts again until they say so. */
  readonly paused = signal(false);
  private running = false;
  private request: AbortController | null = null;
  /** Jobs that failed on this visit. A reload, or the person, tries them again. */
  private readonly failed = new Set<string>();

  /** Works through the approved jobs until each one has its resume or waits for the person. Safe to call at any time. */
  async run(): Promise<void> {
    if (this.running || this.halted() || !this.store.profile()) return;
    this.running = true;
    this.error.set(null);
    const work = async (): Promise<void> => {
      for (let job = this.next(); job; job = this.next()) await (READY.has(job.state) ? this.email(job) : job.read ? this.tailor(job) : this.read(job));
    };
    try {
      // With Nana open in two tabs, only one of them works, so that no AI tokens are paid for twice.
      const locks = navigator.locks as LockManager | null | undefined; // missing in old browsers
      if (locks) await locks.request('nana-work', { ifAvailable: true }, (lock) => (lock ? work() : undefined));
      else await work();
    } finally {
      this.running = false;
      this.doing.set(null);
    }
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

  /** Makes a new resume for a job that has one. */
  async again(job: ApplicationSummary): Promise<void> {
    this.failed.delete(job.id);
    await this.attempt(job, async () => void (await this.board.move(job, 'tailoring')));
    await this.goOn();
  }

  /** The skills to ask about for this job. */
  questions(job: ApplicationDetail): SkillQuestion[] {
    const profile = this.store.profile();
    if (!profile || !job.asks) return [];
    return openQuestions(profile.facts, job.asks.keywords, this.store.answers(), (loadSaved()?.fields.skills ?? '').split(','));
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
    const open = this.board.all().filter((job) => !this.failed.has(job.id));
    return open.find((job) => job.state === 'approved' || job.state === 'tailoring') ?? open.find((job) => READY.has(job.state) && !job.emailChecked);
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
      const detail = await this.api.get(job.id);
      const asks = await readJob(this.askAi(step), detail);
      if (this.halted()) return; // stopped halfway: what was read without the AI is not kept
      await this.api.saveKeywords(job.id, asks);
      this.board.change(job.id, { read: true });
    });
  }

  private tailor(job: ApplicationSummary): Promise<void> {
    return this.attempt(job, async () => {
      let step = `Tailoring your resume for "${job.title}" at ${job.company}.`;
      this.doing.set(step);
      const detail = await this.api.get(job.id);
      const profile = this.store.profile();
      if (!profile || !detail.asks) return void this.board.change(job.id, { read: false });
      if (this.questions(detail).length) return void (await this.board.move(job, 'questions'));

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
        this.failed.add(job.id);
        this.error.set(`${job.title} at ${job.company}: ${describeError(error)}`);
      }
      // Back to where it can start again.
      if (this.board.all().find((item) => item.id === job.id)?.state === 'tailoring') await this.board.move({ id: job.id, state: 'tailoring' }, 'approved').catch(() => undefined);
    }
  }
}
