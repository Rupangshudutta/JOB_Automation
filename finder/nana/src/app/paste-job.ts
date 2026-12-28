import { ChangeDetectionStrategy, Component, inject, output, signal } from '@angular/core';
import { guessPosting, whatIsMissing, type Pasted } from '../../../src/core/pasted';
import { describeError } from './describe-error';
import { JobsApi } from './jobs-api';

const EMPTY: Pasted = { text: '', url: '', title: '', company: '', location: '' };

/** A job that the person found on a site Nana may not read, like LinkedIn or Naukri: they paste it, and Nana takes it from there. */
@Component({
  selector: 'app-paste-job',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './paste-job.html',
  styleUrls: ['./form.css', './paste-job.css'],
})
export class PasteJob {
  private readonly api = inject(JobsApi);

  readonly added = output<{ id: string; added: boolean }>();
  readonly closed = output<void>();

  protected readonly job = signal<Pasted>(EMPTY);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  /** What Nana guessed last. A guess may replace an earlier guess, and never what the person typed. */
  private guess: Partial<Pasted> = {};

  protected set(change: Partial<Pasted>): void {
    this.job.update((job) => ({ ...job, ...change }));
  }

  protected read(text: string): void {
    const now = this.job();
    const found = guessPosting(text);
    const free = (name: 'title' | 'company' | 'location'): string => (now[name] && now[name] !== this.guess[name] ? now[name] : found[name]);
    this.set({ text, title: free('title'), company: free('company'), location: free('location') });
    this.guess = found;
  }

  protected async add(): Promise<void> {
    if (this.busy()) return;
    const missing = whatIsMissing(this.job());
    this.error.set(missing);
    if (missing) return;
    this.busy.set(true);
    try {
      this.added.emit(await this.api.addPasted(this.job()));
    } catch (error) {
      this.error.set(describeError(error));
    } finally {
      this.busy.set(false);
    }
  }
}
