import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import type { ApplicationDetail } from '../../../src/core/applications';
import { Assistant } from './assistant';
import { describeError } from './describe-error';
import { ProfileStore } from './profile-store';

interface Draft {
  has: boolean;
  detail: string;
}

/**
 * Asks about the skills a job wants and the resume does not show. Each answer is kept for every later job.
 * The button that sends the form is in the foot of the job's panel.
 */
@Component({
  selector: 'app-questions',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './questions.html',
  styleUrl: './form.css',
})
export class Questions {
  private readonly assistant = inject(Assistant);
  private readonly store = inject(ProfileStore);

  readonly job = input.required<ApplicationDetail>();
  readonly saved = output<void>();

  readonly questions = computed(() => this.assistant.questions(this.job()));
  private readonly drafts = signal<Readonly<Record<string, Draft>>>({});
  readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  readonly ready = computed(() => !this.questions().length || this.questions().some((item) => this.draft(item.key, item.likely)));

  /** What is chosen now. A skill typed on Find jobs starts as yes. */
  protected draft(key: string, likely: boolean): Draft | null {
    return this.drafts()[key] ?? (likely ? { has: true, detail: '' } : null);
  }

  protected choose(key: string, has: boolean): void {
    this.set(key, { has, detail: this.drafts()[key]?.detail ?? '' });
  }

  protected describe(key: string, detail: string): void {
    this.set(key, { has: true, detail });
  }

  private set(key: string, draft: Draft): void {
    this.drafts.update((all) => ({ ...all, [key]: draft }));
  }

  protected async save(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const answers = this.questions().flatMap(({ key, skill, likely }) => {
        const draft = this.draft(key, likely);
        return draft ? [{ key, skill, has: draft.has, detail: (draft.has && draft.detail.trim()) || null }] : [];
      });
      if (answers.length) await this.store.answer(answers);
      await this.assistant.recheck();
      this.saved.emit();
    } catch (error) {
      this.error.set(describeError(error));
    } finally {
      this.busy.set(false);
    }
  }
}
