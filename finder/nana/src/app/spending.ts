import { Injectable, computed, signal } from '@angular/core';
import { tokensIn, type Ai } from '../../../src/agents/ai';
import { isLimit, loadRun, saveRun, type Run } from '../../../src/web/run-limit';

/** The run has used the tokens the person allowed. Only they can go on. */
export class RunLimitError extends Error {}

/** Counts every AI token Nana uses, and stops it at the person's limit. */
@Injectable({ providedIn: 'root' })
export class Spending {
  private readonly run = signal<Run>(loadRun());
  readonly limit = computed(() => this.run().limit);
  readonly spent = computed(() => this.run().spent);
  /** A question was not asked, because it would have gone over the limit. */
  readonly reached = signal(false);

  add(tokens: number): void {
    const { limit, spent } = loadRun(); // another tab may have counted too
    this.set({ limit, spent: Math.max(spent, this.spent()) + tokens });
  }

  /** The person gives Nana a new limit, and the count starts again. */
  renew(limit: number): boolean {
    if (!isLimit(limit)) return false;
    this.set({ limit, spent: 0 });
    this.reached.set(false);
    return true;
  }

  /** The same AI, asked only while the question still fits under the limit. */
  guard(ai: Ai): Ai {
    return {
      local: ai.local,
      contextTokens: () => ai.contextTokens(),
      completeJson: (system, user, schema) => {
        if (this.spent() + tokensIn(system) + tokensIn(user) <= this.limit()) return ai.completeJson(system, user, schema);
        this.reached.set(true);
        return Promise.reject(new RunLimitError(`Nana reached your limit of ${this.limit().toLocaleString('en')} AI tokens.`));
      },
    };
  }

  private set(run: Run): void {
    this.run.set(run);
    saveRun(run);
  }
}
