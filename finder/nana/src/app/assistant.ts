import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { openQuestions, type SkillQuestion } from '../../../src/agents/questions';
import { readJob } from '../../../src/agents/read-job';
import type { ApplicationDetail, ApplicationSummary } from '../../../src/core/applications';
import { loadSaved } from '../../../src/web/saved';
import { AiSource } from './ai-source';
import { Board } from './board';
import { describeError } from './describe-error';
import { JobsApi } from './jobs-api';
import { ProfileStore } from './profile-store';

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
  private readonly store = inject(ProfileStore);

  /** What Nana is doing now, for the page, or null. */
  readonly doing = signal<string | null>(null);
  readonly error = signal<string | null>(null);
  private running = false;
  /** Jobs that failed on this visit. A reload tries them again. */
  private readonly failed = new Set<string>();

  /** Reads what each approved job asks for, and stops at the ones that need answers. Safe to call at any time. */
  async run(): Promise<void> {
    if (this.running || !this.store.profile()) return;
    this.running = true;
    this.error.set(null);
    const work = async (): Promise<void> => {
      for (let job = this.next(); job; job = this.next()) await this.read(job);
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

  private next(): ApplicationSummary | undefined {
    return this.board.all().find((job) => job.state === 'approved' && !job.read && !this.failed.has(job.id));
  }

  private read(job: ApplicationSummary): Promise<void> {
    return this.attempt(job, async () => {
      this.doing.set(`Reading what ${job.company} asks for in "${job.title}".`);
      const detail = await this.api.get(job.id);
      const asks = await readJob(this.ai.get(), detail);
      await this.api.saveKeywords(job.id, asks);
      this.board.change(job.id, { read: true });
      if (this.questions({ ...detail, asks }).length) await this.board.move(job, 'questions');
    });
  }

  private async attempt(job: ApplicationSummary, step: () => Promise<void>): Promise<void> {
    try {
      await step();
    } catch (error) {
      this.failed.add(job.id);
      // The person moved the job while Nana was working on it: that is their decision, not a failure.
      if (error instanceof HttpErrorResponse && error.status === 409) await this.board.load();
      else this.error.set(`${job.title} at ${job.company}: ${describeError(error)}`);
    }
  }
}
