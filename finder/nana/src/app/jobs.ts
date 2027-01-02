import { NgTemplateOutlet } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterRenderEffect, computed, effect, inject, linkedSignal, signal, untracked, viewChild } from '@angular/core';
import type { JobKeyword } from '../../../src/agents/job';
import {
  LISTS,
  STATES,
  type ApplicationDetail,
  type ApplicationState,
  type ApplicationSummary,
  type ListId,
} from '../../../src/core/applications';
import { scoreBand } from '../../../src/core/score';
import { canImprove } from '../../../src/core/resume-versions';
import { FOUND_KEY } from '../../../src/web/found';
import { Apply } from './apply';
import { Assistant, type Wait } from './assistant';
import { Board } from './board';
import { describeError } from './describe-error';
import { Email } from './email';
import { safeUrl, timeAgo } from './format';
import { JobsApi } from './jobs-api';
import { PasteJob } from './paste-job';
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

/** The way of every job. The panel shows how far this one is. */
const STEPS = ['Approve', 'Questions', 'Resume', 'Form and email', 'Applied'] as const;
const DONE = STEPS.length;
const STEP_OF: Readonly<Record<ApplicationState, number>> = {
  review: 0,
  approved: 1,
  questions: 1,
  tailoring: 2,
  resume_ready: 2,
  ready_to_apply: 3,
  filling: 3,
  needs_answers: 3,
  ready_to_submit: 3,
  applied: DONE,
  interview: DONE,
  closed: DONE,
  rejected: 0,
};
/** Said in the panel when Nana has nothing more to do. */
const OVER: Readonly<Partial<Record<ApplicationState, string>>> = {
  applied: 'You applied to this job. When the employer answers, say so below.',
  interview: 'You have an interview for this job.',
  closed: 'This job is closed.',
  rejected: 'You rejected this job. Refresh never brings it back.',
};
/** What the panel shows about a job. "step" is where the work is. */
const VIEWS = [
  { id: 'step', label: 'This step' },
  { id: 'match', label: 'Match' },
  { id: 'posting', label: 'Posting' },
  { id: 'history', label: 'History' },
] as const;
type View = (typeof VIEWS)[number]['id'];
/** How much of the posting stands beside Approve. The rest is one press away. */
const EXCERPT = 600;

/** Sources one Refresh asks. There are far more, so the next Refresh goes on with the others. */
const SOURCES_PER_REFRESH = 10;
const HOUR = 3_600_000;
/** Up to this width the panel covers the page (jobs.css has the same number). */
const NARROW = 860;
const POSTED = [
  { hours: 0, label: 'Any time' },
  { hours: 24, label: 'Last 24 hours' },
  { hours: 168, label: 'Last 7 days' },
  { hours: 720, label: 'Last 30 days' },
] as const;

@Component({
  selector: 'app-jobs',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Apply, Email, NgTemplateOutlet, PasteJob, Questions, Tailored],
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
  protected readonly steps = STEPS;
  protected readonly views = VIEWS;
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
  /** The box for a pasted job is open. */
  protected readonly pasting = signal(false);
  protected readonly selected = signal<ApplicationDetail | null>(null);
  protected readonly selectedId = signal<string | null>(null);
  protected readonly busy = signal<ReadonlySet<string>>(new Set());
  /** Goes back to the step when another job is opened, or when this one moves on. */
  protected readonly view = linkedSignal<string, View>({ source: () => `${this.selected()?.id} ${this.selected()?.state}`, computation: () => 'step' });
  /** The step's own part of the panel. Its main button is in the foot. */
  protected readonly questionsPart = viewChild(Questions);
  protected readonly resumePart = viewChild(Tailored);
  private readonly bar = viewChild.required<ElementRef<HTMLElement>>('bar');
  private readonly panel = viewChild<ElementRef<HTMLElement>>('panel');

  /** What the job in the notice needs from the person now. It goes away once they did it. */
  protected readonly needed = computed(() => {
    const job = this.all().find(({ id }) => id === this.notice()?.job?.id);
    const wait = job && this.assistant.waitsFor(job);
    return wait?.help ? wait.text : null;
  });

  /** Jobs with questions for the person, apart from the one they are looking at. */
  protected readonly asking = computed(() => this.all().filter((job) => job.state === 'questions' && job.id !== this.selectedId()));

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
    // A new version of the resume does not move the job, so it is read again for that.
    effect(() => {
      const { job } = this.assistant.remade() ?? {};
      untracked(() => {
        const shown = this.selected();
        if (shown && shown.id === job) void this.open(shown);
      });
    });
    // A new step, like Nana's questions, starts at the top of the panel, so that it is never above what is on the screen.
    const step = computed(() => `${this.selected()?.id} ${this.selected()?.state}`);
    afterRenderEffect(() => {
      step();
      const panel = this.panel()?.nativeElement;
      if (panel) panel.scrollTop = 0;
    });
    this.board.clear();
    this.store.clear();
    // Go with AI on Find jobs opens Nana with "?find". Taken out of the address, so that a reload does not search again.
    const asked = new URLSearchParams(location.search).has('find');
    if (asked) history.replaceState(null, '', location.pathname);
    void this.load().then(async () => {
      const added = this.error() ? 0 : await this.addFound();
      // Also on a first visit with a saved profile, instead of showing an empty page.
      if (!this.error() && (asked || (!this.all().length && this.api.hasProfile()))) await this.findJobs(false, added);
      await this.assistant.run();
    });
    // Nana may be open already: in another tab during the search, or kept by the browser behind the Back button.
    const search = (event: StorageEvent): void => {
      if (event.key === FOUND_KEY && event.newValue) void this.addFound();
    };
    const back = (event: PageTransitionEvent): void => {
      if (event.persisted) void this.addFound();
    };
    addEventListener('storage', search);
    addEventListener('pageshow', back);
    inject(DestroyRef).onDestroy(() => {
      removeEventListener('storage', search);
      removeEventListener('pageshow', back);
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

  /** A new version of the resume waits for the person's choice. */
  protected hasNewResume(job: ApplicationDetail): boolean {
    return canImprove(job.state) && !!job.resume?.proposed;
  }

  protected stateLabel(state: ApplicationState): string {
    return STATES[state].label;
  }

  /** What stands beside a job in the list: for an approved job, what it waits for. */
  protected chip(job: ApplicationSummary): string {
    return this.assistant.waitsFor(job)?.short ?? this.stateLabel(job.state);
  }

  /** How the words beside a job look: it waits for the person, or it is ready for the form, or Nana is on it. */
  protected chipKind(job: ApplicationSummary): 'ask' | 'good' | '' {
    if (job.state === 'ready_to_apply') return 'good';
    const theirs = job.state === 'questions' || job.state === 'resume_ready' || job.state === 'needs_answers' || job.state === 'ready_to_submit';
    return theirs || this.assistant.waitsFor(job)?.help ? 'ask' : '';
  }

  protected stepOf(job: ApplicationSummary): number {
    return STEP_OF[job.state];
  }

  protected over(job: ApplicationSummary): string | null {
    return OVER[job.state] ?? null;
  }

  protected excerpt(job: ApplicationDetail): string {
    const text = job.description.trim();
    return text.length > EXCERPT ? `${text.slice(0, text.lastIndexOf(' ', EXCERPT))}…` : text;
  }

  protected place(job: ApplicationSummary): string {
    return [job.company, job.location ?? 'Location not stated', job.workMode !== 'unknown' && job.workMode, job.experienceMin !== null && `${job.experienceMin}+ years`].filter(Boolean).join(' · ');
  }

  /** The job was read without the AI, so it is worth reading again while the resume can still change. */
  protected readAgain(job: ApplicationDetail): string | null {
    if (!job.asks?.note || !(job.state === 'questions' || canImprove(job.state))) return null;
    return `Your AI did not read this job, so Nana only knows the skills on its own list.${job.state === 'questions' ? '' : ' After reading it again, you can make your resume again with what Nana found.'}`;
  }

  /** Nana went straight to tailoring. Said out loud, because the person expects questions. */
  protected noQuestions(job: ApplicationDetail): string | null {
    if (!job.asks || (job.state !== 'tailoring' && job.state !== 'resume_ready') || job.history.some((step) => step.to === 'questions')) return null;
    return job.asks.keywords.length
      ? 'Nana had no questions for this job. Your resume and your earlier answers already told it what it needs.'
      : 'Nana had no questions for this job, because the posting names no skills.';
  }

  /** Takes the person to the step that a job waits for. */
  protected help(job: ApplicationSummary, kind: Wait['help']): void {
    if (kind === 'go-on') void this.assistant.goOn();
    if (kind === 'retry') void this.assistant.retry(job);
    if (kind !== 'resume' && kind !== 'limit') return;
    if (window.innerWidth <= NARROW) this.close(); // there the panel covers the page
    const place = document.querySelector<HTMLElement>(kind === 'resume' ? '#resume' : '#limit');
    place?.scrollIntoView();
    place?.focus({ preventScroll: true });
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
      return;
    } finally {
      this.loading.set(false);
    }
    await this.correctScores();
  }

  /** Jobs that were found before the Apex fix. A failure is not worth a message: the next visit tries again. */
  private async correctScores(): Promise<void> {
    try {
      let corrected = false;
      for (const job of this.all()) if (await this.api.correctFit(job)) corrected = true;
      if (corrected) await this.board.load(); // the best match goes first again
    } catch {
      // see above
    }
  }

  /** Asks the job sources for new openings first, then searches. */
  protected refresh(): Promise<void> {
    return this.findJobs(true);
  }

  /** Takes over what the person found on Find jobs. Returns how many of those jobs are new here. */
  private async addFound(): Promise<number> {
    try {
      const result = await this.api.addFound();
      if (!result) return 0;
      await this.board.load();
      const { added } = result;
      this.notice.set({ text: added ? `${added} new ${added === 1 ? 'job' : 'jobs'} from Find jobs in To review.` : 'The jobs you found on Find jobs are in your lists already.' });
      return added;
    } catch (error) {
      this.error.set(describeError(error));
      return 0;
    }
  }

  /** Finds the jobs that fit, and shows everything again. `before` jobs were just added from Find jobs. */
  private async findJobs(askSources = false, before = 0): Promise<void> {
    if (this.searching()) return;
    this.searching.set('Searching for jobs that fit you.');
    this.error.set(null);
    this.notice.set(null);
    try {
      const asked = askSources && this.api.hasProfile() ? await this.askSources() : '';
      this.searching.set('Searching for jobs that fit you.');
      const { added, matches } = await this.api.findNew();
      await this.board.load();
      this.notice.set({ text: `${this.summary(added + before, matches)}${asked}` });
    } catch (error) {
      this.error.set(describeError(error));
    } finally {
      this.searching.set(null);
    }
  }

  /** Shows the job that was pasted, wherever it is. Someone may paste one that Nana found, or that they rejected. */
  protected async pasted({ id, added }: { id: string; added: boolean }): Promise<void> {
    this.pasting.set(false);
    this.error.set(null);
    try {
      await this.board.load();
    } catch (error) {
      this.error.set(describeError(error));
    }
    const job = this.all().find((item) => item.id === id);
    if (!job) return;
    this.follow(job);
    const { label } = LISTS.find((item) => item.id === STATES[job.state].list)!;
    this.notice.set({ text: added ? `${job.title} at ${job.company} is in To review.` : `You have this job already. It is in ${label}.` });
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
    const known = (): ApplicationSummary | undefined => this.all().find((item) => item.id === job.id);
    const before = known();
    try {
      const detail = await this.api.get(job.id);
      // Another tab moved it: the list learns that here. If this page changed it meanwhile, the list is the newer one.
      if (before && before === known()) this.board.change(job.id, { state: detail.state, emailChecked: detail.emailChecked });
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
    this.bar().nativeElement.scrollIntoView();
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
      // An approved job stays open, so that the person sees what Nana does with it, and its questions.
      if (list.id !== this.list() && action.to !== 'approved') this.close();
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
