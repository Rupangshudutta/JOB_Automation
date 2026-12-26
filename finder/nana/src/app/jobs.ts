import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import type { JobKeyword } from '../../../src/agents/job';
import {
  LISTS,
  STATES,
  type ApplicationDetail,
  type ApplicationState,
  type ApplicationSummary,
  type ListId,
} from '../../../src/core/applications';
import { Apply } from './apply';
import { Assistant } from './assistant';
import { Board } from './board';
import { describeError } from './describe-error';
import { Email } from './email';
import { safeUrl, scoreBand, timeAgo } from './format';
import { JobsApi } from './jobs-api';
import { ProfileStore } from './profile-store';
import { Spending } from './spending';
import { Questions } from './questions';
import { Tailored } from './tailored';

interface Action {
  to: ApplicationState;
  label: string;
  kind: 'yes' | 'no' | 'plain';
}

/** What a person can do by hand. Everything else that moves a job is Nana's own work. */
const ACTIONS: Readonly<Record<ListId, readonly Action[]>> = {
  review: [
    { to: 'approved', label: 'Approve', kind: 'yes' },
    { to: 'rejected', label: 'Reject', kind: 'no' },
  ],
  progress: [
    { to: 'applied', label: 'I applied myself', kind: 'plain' },
    { to: 'rejected', label: 'Reject', kind: 'no' },
  ],
  applied: [
    { to: 'interview', label: 'Got an interview', kind: 'yes' },
    { to: 'closed', label: 'Close it', kind: 'plain' },
    { to: 'applied', label: 'Back to applied', kind: 'plain' },
  ],
  rejected: [{ to: 'review', label: 'Back to review', kind: 'plain' }],
};

/** Sources one Refresh asks. There are far more, so the next Refresh goes on with the others. */
const SOURCES_PER_REFRESH = 10;
const HOUR = 3_600_000;
const POSTED = [
  { hours: 0, label: 'Any time' },
  { hours: 24, label: 'Last 24 hours' },
  { hours: 168, label: 'Last 7 days' },
  { hours: 720, label: 'Last 30 days' },
] as const;

@Component({
  selector: 'app-jobs',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Apply, Email, Questions, Tailored],
  templateUrl: './jobs.html',
  styleUrl: './jobs.css',
})
export class Jobs {
  private readonly api = inject(JobsApi);
  private readonly board = inject(Board);
  private readonly store = inject(ProfileStore);
  protected readonly assistant = inject(Assistant);
  protected readonly spending = inject(Spending);

  protected readonly lists = LISTS;
  protected readonly posted = POSTED;
  protected readonly scoreBand = scoreBand;
  protected readonly timeAgo = timeAgo;
  protected readonly safeUrl = safeUrl;

  protected readonly all = this.board.all;
  protected readonly list = signal<ListId>('review');
  protected readonly minScore = signal(0);
  protected readonly postedHours = signal(0);
  protected readonly loading = signal(true);
  /** What the search for new openings is doing, or null. */
  protected readonly searching = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly notice = signal<{ text: string; job?: ApplicationSummary } | null>(null);
  protected readonly selected = signal<ApplicationDetail | null>(null);
  protected readonly selectedId = signal<string | null>(null);
  protected readonly busy = signal<ReadonlySet<string>>(new Set());

  protected readonly counts = computed(() => {
    const counts: Record<ListId, number> = { review: 0, progress: 0, applied: 0, rejected: 0 };
    for (const job of this.all()) counts[STATES[job.state].list] += 1;
    return counts;
  });
  private readonly inList = computed(() => this.all().filter((job) => STATES[job.state].list === this.list()));
  protected readonly shown = computed(() => {
    const since = this.postedHours() ? Date.now() - this.postedHours() * HOUR : 0;
    return this.inList().filter((job) => job.score >= this.minScore() && (!since || (job.postedAt ?? 0) >= since));
  });
  /** Said out loud, so that a filter never looks like a job that is gone. */
  protected readonly hidden = computed(() => this.inList().length - this.shown().length);

  constructor() {
    // Nana can move a job while the person looks at it: then its details are read again.
    effect(() => {
      const shown = this.selected();
      const job = this.all().find((item) => item.id === shown?.id);
      if (shown && job && (job.state !== shown.state || job.emailChecked !== shown.emailChecked)) void this.open(job);
    });
    this.board.clear();
    this.store.clear();
    // Go with AI on Find jobs opens Nana with "?find". Taken out of the address, so that a reload does not search again.
    const asked = new URLSearchParams(location.search).has('find');
    if (asked) history.replaceState(null, '', location.pathname);
    void this.load().then(async () => {
      // Also on a first visit with a saved profile, instead of showing an empty page.
      if (!this.error() && (asked || (!this.all().length && this.api.hasProfile()))) await this.findJobs();
      await this.assistant.run();
    });
  }

  protected actions(job: ApplicationSummary): readonly Action[] {
    const next: readonly string[] = STATES[job.state].next;
    return ACTIONS[STATES[job.state].list].filter((action) => next.includes(action.to));
  }

  /** The states in which the employer's form is what counts. */
  protected canApply(state: ApplicationState): boolean {
    return state === 'ready_to_apply' || state === 'filling' || state === 'needs_answers' || state === 'ready_to_submit';
  }

  /** From the approved resume on, also after applying: an email can still help then. */
  protected canEmail(state: ApplicationState): boolean {
    return this.canApply(state) || STATES[state].list === 'applied';
  }

  protected stateLabel(state: ApplicationState): string {
    return STATES[state].label;
  }

  protected keywordList(keywords: readonly JobKeyword[]): string {
    return keywords.map((item) => (item.must ? item.term : `${item.term} (nice to have)`)).join(', ');
  }

  protected show(list: ListId): void {
    this.list.set(list);
    this.notice.set(null);
    this.close();
  }

  protected clearFilters(): void {
    this.minScore.set(0);
    this.postedHours.set(0);
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      await Promise.all([this.board.load(), this.store.load()]);
    } catch (error) {
      this.error.set(describeError(error));
    } finally {
      this.loading.set(false);
    }
  }

  /** Asks the job sources for new openings first, then searches. */
  protected refresh(): Promise<void> {
    return this.findJobs(true);
  }

  /** Finds the jobs that fit, and shows everything again. */
  private async findJobs(askSources = false): Promise<void> {
    if (this.searching()) return;
    this.searching.set('Searching for jobs that fit you.');
    this.error.set(null);
    this.notice.set(null);
    try {
      const asked = askSources && this.api.hasProfile() ? await this.askSources() : '';
      this.searching.set('Searching for jobs that fit you.');
      const { added, matches } = await this.api.findNew();
      await this.board.load();
      this.notice.set({ text: `${this.summary(added, matches)}${asked}` });
    } catch (error) {
      this.error.set(describeError(error));
    } finally {
      this.searching.set(null);
    }
  }

  /** Returns a sentence for the person. A source that does not answer never stops the search in what is there. */
  private async askSources(): Promise<string> {
    let done = 0;
    let silent = 0;
    let names = '';
    try {
      while (done < SOURCES_PER_REFRESH) {
        this.searching.set(`Asking the job sources for new openings: ${done} of ${SOURCES_PER_REFRESH} done${names}.`);
        const { source, answered, full } = await this.api.checkSource();
        if (full) return ' No more openings can be added today, because the free database is full until 5:30 AM India time.';
        if (!source) break;
        done += 1;
        if (!answered) silent += 1;
        names = `, last ${source}`;
      }
    } catch {
      return ` The job sources could not all be asked just now (${done - silent} answered).`;
    }
    if (!done) return ' Every job source was asked less than an hour ago.';
    return ` Nana asked ${done} job ${done === 1 ? 'source' : 'sources'}${silent ? `, and ${silent} did not answer` : ''}.`;
  }

  private summary(added: number, matches: number): string {
    if (added) return `${added} new ${added === 1 ? 'job' : 'jobs'} in To review.`;
    return matches
      ? 'Nothing new right now. Every good match is already in your lists.'
      : 'No job fits your profile well right now. Add roles or skills on Find jobs, or tick more boxes there.';
  }

  protected async open(job: ApplicationSummary): Promise<void> {
    this.selectedId.set(job.id);
    try {
      const detail = await this.api.get(job.id);
      if (this.selectedId() === job.id) this.selected.set(detail); // a slow answer must not replace a newer choice
    } catch (error) {
      this.error.set(describeError(error));
    }
  }

  protected close(): void {
    this.selectedId.set(null);
    this.selected.set(null);
  }

  /** Goes to the list a job has moved to, and opens it there. */
  protected follow(job: ApplicationSummary): void {
    this.show(STATES[job.state].list);
    this.clearFilters();
    void this.open(job);
  }

  protected async act(job: ApplicationSummary, action: Action): Promise<void> {
    if (this.busy().has(job.id)) return; // a second click while the first request is running
    this.setBusy(job.id, true);
    this.error.set(null);
    this.notice.set(null);
    try {
      const state = await this.board.move(job, action.to);
      const moved = { ...job, state };
      const list = LISTS.find((item) => item.id === STATES[state].list)!;
      this.notice.set({ text: `${job.title} at ${job.company} is now in ${list.label}.`, job: moved });
      if (list.id !== this.list()) this.close();
      void this.assistant.run();
    } catch (error) {
      this.error.set(describeError(error));
      // Another tab or device moved it first: show how things really stand.
      if (error instanceof HttpErrorResponse && error.status === 409) await this.board.load();
    } finally {
      this.setBusy(job.id, false);
    }
  }

  /** The questions are answered, or the resume was decided on: show where the job is now, and let Nana go on. */
  protected async answered(): Promise<void> {
    const job = this.all().find((item) => item.id === this.selectedId());
    if (job && job.state === this.selected()?.state) await this.open(job); // a new state is shown by the effect above
    void this.assistant.run();
  }

  /** The person lets Nana use more tokens. */
  protected goOn(limit: number): void {
    if (this.spending.renew(limit)) void this.assistant.goOn();
  }

  private setBusy(id: string, busy: boolean): void {
    this.busy.update((ids) => {
      const next = new Set(ids);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });
  }
}
