import { Injectable, inject, signal } from '@angular/core';
import type { ApplicationState, ApplicationSummary } from '../../../src/core/applications';
import { JobsApi } from './jobs-api';

/** The person's jobs, shared by the lists and by Nana's own work, so that both always see the same state. */
@Injectable({ providedIn: 'root' })
export class Board {
  private readonly api = inject(JobsApi);
  private readonly jobs = signal<ApplicationSummary[]>([]);
  readonly all = this.jobs.asReadonly();

  async load(): Promise<void> {
    this.jobs.set(await this.api.list());
  }

  /** Another person may sign in on this page after this one. */
  clear(): void {
    this.jobs.set([]);
  }

  /** Moves a job, and shows it in its new place only once the server has agreed. */
  async move(job: Pick<ApplicationSummary, 'id' | 'state'>, to: ApplicationState): Promise<ApplicationState> {
    const { state } = await this.api.move(job.id, job.state, to);
    this.change(job.id, { state });
    return state;
  }

  change(id: string, values: Partial<ApplicationSummary>): void {
    this.jobs.update((jobs) => jobs.map((job) => (job.id === id ? { ...job, ...values } : job)));
  }
}
