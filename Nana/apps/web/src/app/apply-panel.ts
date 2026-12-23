import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import type { Observable } from 'rxjs';
import { type FormAsk, ApplyApi, type GivenAnswer, type Remember } from './apply-api';
import { describeError } from './describe-error';
import type { JobDetail } from './jobs-api';

interface Draft {
  answer: string;
  remember: Remember;
}

/** Statuses in which the job panel shows the application form section. */
export const APPLY_STATUSES: ReadonlySet<string> = new Set([
  'ready_to_apply', 'filling', 'needs_input', 'ready_to_submit', 'manual_required', 'submitted',
]);

/**
 * Phase 3 in the job panel: fill the employer's form, answer what Nana asks, then submit yourself.
 * Nana fills the form in its own browser window and never clicks Submit.
 */
@Component({
  selector: 'app-apply-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './apply-panel.html',
  styleUrl: './apply-panel.css',
})
export class ApplyPanel {
  private readonly api = inject(ApplyApi);

  readonly job = input.required<JobDetail>();
  /** The job changed on the server: reload it. The message, if any, is for the notice banner. */
  readonly changed = output<string | null>();

  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly urlInput = signal('');
  /** Your answers being typed, by question id. Starts from Nana's suggestion. */
  private readonly drafts = signal<Readonly<Record<string, Draft>>>({});

  protected readonly openAsks = computed(() => (this.job().asks ?? []).filter((ask) => ask.status === 'open'));
  protected readonly fields = computed(() => this.job().fill?.report.fields ?? []);
  protected readonly filled = computed(() => this.fields().filter((f) => f.action === 'fill'));
  protected readonly leftForYou = computed(() => this.fields().filter((f) => f.action === 'leave' || f.ok === false));
  protected readonly blank = computed(() => this.fields().filter((f) => f.action === 'blank'));
  protected readonly host = computed(() => hostOf(this.job().formUrl ?? this.job().url));
  /** Statuses where you can (re)start filling, or say you applied yourself. */
  protected readonly canAct = computed(() => ['ready_to_apply', 'needs_input', 'ready_to_submit', 'manual_required'].includes(this.job().status));

  protected draft(ask: FormAsk): Draft {
    return this.drafts()[ask.id] ?? {
      answer: ask.suggestion ?? '',
      remember: ask.suggestedScope,
    };
  }

  protected setAnswer(ask: FormAsk, answer: string): void {
    this.drafts.update((all) => ({ ...all, [ask.id]: { ...this.draft(ask), answer } }));
  }

  protected toggleOption(ask: FormAsk, option: string, checked: boolean): void {
    const chosen = new Set(this.draft(ask).answer.split('\n').filter(Boolean));
    if (checked) chosen.add(option);
    else chosen.delete(option);
    this.setAnswer(ask, ask.options.filter((o) => chosen.has(o)).join('\n'));
  }

  protected isChosen(ask: FormAsk, option: string): boolean {
    return this.draft(ask).answer.split('\n').includes(option);
  }

  protected setRemember(ask: FormAsk, remember: string): void {
    this.drafts.update((all) => ({ ...all, [ask.id]: { ...this.draft(ask), remember: remember as Remember } }));
  }

  /** Required questions must be answered; optional ones you leave empty are skipped. */
  protected readonly missing = computed(() =>
    this.openAsks().filter((ask) => ask.required && !(this.drafts()[ask.id]?.answer ?? ask.suggestion ?? '').trim()).length,
  );

  protected saveAnswers(): void {
    const answers: GivenAnswer[] = this.openAsks()
      .map((ask) => ({ askId: ask.id, ...this.draft(ask) }))
      .filter((given) => given.answer.trim())
      .map(({ askId, answer, remember }) => ({ askId, answer: answer.trim(), remember }));
    if (!answers.length) return;
    this.run(this.api.answer(this.job().id, answers), (result) =>
      result.status === 'filling' ? 'Answers saved. Nana is filling the form again in its browser window.' : 'Answers saved.');
  }

  protected fill(): void {
    const url = this.urlInput().trim();
    this.run(this.api.fill(this.job().id, url || undefined), () =>
      'Nana is opening the form in its own browser window. It fills what it knows and never clicks Submit.');
  }

  protected markSubmitted(): void {
    this.run(this.api.submitted(this.job().id), () => `Marked as submitted: ${this.job().title} at ${this.job().companyName}.`);
  }

  protected screenshotUrl(): string {
    return this.api.screenshotUrl(this.job().id);
  }

  protected setUrl(value: string): void {
    this.urlInput.set(value);
  }

  private run<T>(request: Observable<T>, message: (result: T) => string): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    request.subscribe({
      next: (result) => {
        this.busy.set(false);
        this.drafts.set({});
        this.urlInput.set('');
        this.changed.emit(message(result));
      },
      error: (error: unknown) => {
        this.busy.set(false);
        this.error.set(describeError(error));
      },
    });
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}
