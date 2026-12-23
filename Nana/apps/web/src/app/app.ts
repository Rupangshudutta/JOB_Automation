import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { describeError } from './describe-error';
import { safeUrl, scoreBand, stringList, timeAgo } from './format';
import { Answers } from './answers';
import { APPLY_STATUSES, ApplyPanel } from './apply-panel';
import { Outreach } from './outreach';
import { type Decision, type JobDetail, type JobSummary, JobsApi, type JobView } from './jobs-api';

type View = JobView | 'outreach' | 'answers';

interface Tab {
  id: View;
  label: string;
}

const TABS: readonly Tab[] = [
  { id: 'review', label: 'To review' },
  { id: 'approved', label: 'Approved' },
  { id: 'rejected', label: 'Rejected' },
  { id: 'filtered', label: 'Filtered out' },
  { id: 'outreach', label: 'Outreach' },
  { id: 'answers', label: 'Answers' },
];

const POSTED_OPTIONS = [
  { hours: undefined, label: 'Any time' },
  { hours: 1, label: 'Last hour' },
  { hours: 24, label: 'Last 24 hours' },
  { hours: 168, label: 'Last 7 days' },
] as const;

/** While an application is in one of these, the worker is (about to be) tailoring its resume. */
const TAILORING_STATUSES: ReadonlySet<string> = new Set(['approved', 'tailoring']);
/** The detail panel checks again every few seconds while the worker is busy with the job. */
const WORKING_STATUSES: ReadonlySet<string> = new Set([...TAILORING_STATUSES, 'filling']);
const POLL_MS = 4000;

const STATUS_LABELS: Readonly<Record<string, string>> = {
  approved: 'Approved, tailoring queued',
  tailoring: 'Tailoring resume',
  resume_review: 'Resume ready to review',
  ready_to_apply: 'Ready to apply',
  filling: 'Filling the form',
  needs_input: 'Nana has questions',
  ready_to_submit: 'Filled: you submit',
  manual_required: 'Apply yourself',
  submitted: 'Submitted',
};

@Component({
  selector: 'app-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Outreach, Answers, ApplyPanel],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  private readonly api = inject(JobsApi);

  protected readonly tabs = TABS;
  protected readonly postedOptions = POSTED_OPTIONS;
  protected readonly scoreBand = scoreBand;
  protected readonly stringList = stringList;
  protected readonly timeAgo = timeAgo;
  protected readonly safeUrl = safeUrl;
  protected readonly applyStatuses = APPLY_STATUSES;

  protected readonly view = signal<View>('review');
  protected readonly minScore = signal(0);
  protected readonly postedWithinHours = signal<number | undefined>(undefined);
  protected readonly jobs = signal<JobSummary[]>([]);
  protected readonly total = signal(0);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);
  protected readonly selected = signal<JobDetail | null>(null);
  protected readonly selectedId = signal<string | null>(null);
  protected readonly busyIds = signal<ReadonlySet<string>>(new Set());

  protected readonly emptyMessage = computed(() => {
    switch (this.view()) {
      case 'review':
        return 'Nothing waiting for review. New jobs appear here when the worker finds them.';
      case 'filtered':
        return 'Nothing was filtered out with these settings.';
      default:
        return 'No jobs here yet.';
    }
  });

  protected readonly resumeBusy = signal(false);

  /** Counts requests so a slow answer for an old tab cannot overwrite the tab you are looking at now. */
  private loadTicket = 0;
  private pollTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopPolling());
    this.load();
  }

  protected setView(view: View): void {
    this.view.set(view);
    this.notice.set(null);
    this.closeDetail();
    if (view !== 'outreach' && view !== 'answers') this.load();
  }

  protected setMinScore(value: string): void {
    this.minScore.set(Number(value));
    this.load();
  }

  protected setPosted(value: string): void {
    this.postedWithinHours.set(value === '' ? undefined : Number(value));
    this.load();
  }

  protected load(): void {
    const view = this.view();
    if (view === 'outreach' || view === 'answers') return; // these tabs load their own data
    const ticket = ++this.loadTicket;
    this.loading.set(true);
    this.error.set(null);
    this.api
      .list({ view, minScore: this.minScore(), postedWithinHours: this.postedWithinHours() })
      .subscribe({
        next: (list) => {
          if (ticket !== this.loadTicket) return;
          this.jobs.set(list.jobs);
          this.total.set(list.total);
          this.loading.set(false);
        },
        error: (error: unknown) => {
          if (ticket !== this.loadTicket) return;
          this.error.set(describeError(error));
          this.loading.set(false);
        },
      });
  }

  protected open(job: JobSummary): void {
    this.selectedId.set(job.id);
    this.loadDetail(job.id);
  }

  protected closeDetail(): void {
    this.stopPolling();
    this.selectedId.set(null);
    this.selected.set(null);
  }

  /** Loads the detail panel; while the worker is tailoring the resume, checks again every few seconds. */
  private loadDetail(id: string): void {
    this.stopPolling();
    this.api.get(id).subscribe({
      next: (detail) => {
        if (this.selectedId() !== id) return;
        this.selected.set(detail);
        this.jobs.update((jobs) => jobs.map((j) => (j.id === id ? { ...j, status: detail.status } : j)));
        if (WORKING_STATUSES.has(detail.status)) {
          this.pollTimer = setTimeout(() => this.loadDetail(id), POLL_MS);
        }
      },
      error: (error: unknown) => this.error.set(describeError(error)),
    });
  }

  private stopPolling(): void {
    if (this.pollTimer !== undefined) clearTimeout(this.pollTimer);
    this.pollTimer = undefined;
  }

  protected resumeWorking(job: JobDetail): boolean {
    return TAILORING_STATUSES.has(job.status);
  }

  protected canApproveResume(job: JobDetail): boolean {
    return job.status === 'resume_review' && job.resume?.status === 'draft';
  }

  protected approveResume(job: JobDetail): void {
    this.resumeBusy.set(true);
    this.api.approveResume(job.id).subscribe({
      next: (result) => {
        this.resumeBusy.set(false);
        this.notice.set(`Resume version ${result.version} approved for ${job.title} at ${job.companyName}. It is ready to apply.`);
        this.loadDetail(job.id);
      },
      error: (error: unknown) => {
        this.resumeBusy.set(false);
        this.error.set(describeError(error));
      },
    });
  }

  protected regenerateResume(job: JobDetail): void {
    this.resumeBusy.set(true);
    this.api.regenerateResume(job.id).subscribe({
      next: () => {
        this.resumeBusy.set(false);
        this.loadDetail(job.id);
      },
      error: (error: unknown) => {
        this.resumeBusy.set(false);
        this.error.set(describeError(error));
      },
    });
  }

  /** The form section changed the job on the server (fill started, answers saved, submitted). */
  protected applyChanged(job: JobDetail, message: string | null): void {
    if (message) this.notice.set(message);
    this.loadDetail(job.id);
  }

  protected resumePdfUrl(job: JobDetail): string {
    return this.api.resumePdfUrl(job.id);
  }

  protected statusLabel(status: string): string {
    return STATUS_LABELS[status] ?? status.replace(/_/g, ' ');
  }

  protected canApprove(): boolean {
    return this.view() !== 'approved';
  }

  protected canReject(): boolean {
    return this.view() !== 'rejected';
  }

  protected decide(job: JobSummary, decision: Decision): void {
    if (this.busyIds().has(job.id)) return; // ignore a double click while the first request is running
    this.setBusy(job.id, true);
    this.error.set(null);
    this.api.decide(job.id, decision).subscribe({
      next: (result) => {
        const verb = result.status === 'approved' ? 'Approved' : 'Rejected';
        this.notice.set(`${verb}: ${job.title} at ${job.companyName}. Change your mind in the ${verb} tab.`);
        if (this.view() === 'filtered') {
          this.jobs.update((jobs) => jobs.map((j) => (j.id === job.id ? { ...j, status: result.status } : j)));
        } else {
          this.jobs.update((jobs) => jobs.filter((j) => j.id !== job.id));
          this.total.update((total) => Math.max(total - 1, 0));
          if (this.selectedId() === job.id) this.closeDetail();
        }
        this.setBusy(job.id, false);
      },
      error: (error: unknown) => {
        this.error.set(describeError(error));
        this.setBusy(job.id, false);
      },
    });
  }

  protected isBusy(id: string): boolean {
    return this.busyIds().has(id);
  }

  protected eligibilityLabel(job: JobSummary): string {
    switch (job.locationEligibility) {
      case 'eligible':
        return 'Open to India';
      case 'ineligible':
        return 'Not open to India';
      default:
        return 'Check location';
    }
  }

  protected experienceLabel(job: JobSummary): string | null {
    if (job.experienceMin === null) return null;
    return job.experienceMax === null ? `${job.experienceMin}+ years` : `${job.experienceMin} to ${job.experienceMax} years`;
  }

  private setBusy(id: string, busy: boolean): void {
    this.busyIds.update((ids) => {
      const next = new Set(ids);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });
  }
}

export { describeError } from './describe-error';
