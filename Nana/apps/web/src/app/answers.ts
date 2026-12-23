import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import type { Observable } from 'rxjs';
import { ApplyApi, type SavedAnswer } from './apply-api';
import { describeError } from './describe-error';

/**
 * Answer memory (design 8.3): what Nana reuses on later forms. Correct or forget anything here,
 * and copy answers into LinkedIn or Naukri forms, which you fill yourself.
 */
@Component({
  selector: 'app-answers',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './answers.html',
  styleUrl: './answers.css',
})
export class Answers {
  private readonly api = inject(ApplyApi);

  protected readonly answers = signal<SavedAnswer[] | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);
  protected readonly editing = signal<string | null>(null);
  protected readonly busy = signal(false);

  constructor() {
    this.load();
  }

  protected load(): void {
    this.api.listAnswers().subscribe({
      next: (answers) => this.answers.set(answers),
      error: (error: unknown) => this.error.set(describeError(error)),
    });
  }

  protected save(answer: SavedAnswer, value: string): void {
    const text = value.trim();
    if (!text || text === answer.answer) {
      this.editing.set(null);
      return;
    }
    this.act(this.api.editAnswer(answer.id, text), `Updated: ${answer.questionText}`);
  }

  protected forget(answer: SavedAnswer): void {
    this.act(this.api.deleteAnswer(answer.id), `Forgotten: ${answer.questionText}. Nana will ask you again next time.`);
  }

  protected copy(answer: SavedAnswer): void {
    navigator.clipboard?.writeText(answer.answer).then(
      () => this.notice.set('Copied to the clipboard.'),
      () => this.error.set('Could not copy. Select the answer and copy it yourself.'),
    );
  }

  private act(request: Observable<unknown>, message: string): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    request.subscribe({
      next: () => {
        this.busy.set(false);
        this.editing.set(null);
        this.notice.set(message);
        this.load();
      },
      error: (error: unknown) => {
        this.busy.set(false);
        this.error.set(describeError(error));
      },
    });
  }
}
