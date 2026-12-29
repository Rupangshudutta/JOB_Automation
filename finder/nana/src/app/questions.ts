import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal, viewChild } from '@angular/core';
import type { ApplicationDetail } from '../../../src/core/applications';
import { Assistant } from './assistant';
import { describeError } from './describe-error';
import { SkillFields } from './skill-fields';

/**
 * Asks about the skills a job wants and the resume does not show. Each answer is kept for every later job.
 * The button that sends the form is in the foot of the job's panel.
 */
@Component({
  selector: 'app-questions',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SkillFields],
  templateUrl: './questions.html',
  styleUrl: './form.css',
})
export class Questions {
  private readonly assistant = inject(Assistant);

  readonly job = input.required<ApplicationDetail>();
  readonly saved = output<void>();

  readonly questions = computed(() => this.assistant.questions(this.job()));
  private readonly fields = viewChild(SkillFields);
  readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  readonly ready = computed(() => !this.questions().length || !!this.fields()?.answers().length);

  protected async save(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.fields()?.save();
      await this.assistant.recheck();
      this.saved.emit();
    } catch (error) {
      this.error.set(describeError(error));
    } finally {
      this.busy.set(false);
    }
  }
}
