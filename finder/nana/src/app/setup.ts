import { Injectable, inject, signal } from '@angular/core';
import { loadSaved } from '../../../src/web/saved';
import { AiSource } from './ai-source';

/** What Nana needs from Find jobs before it can work: the resume's text and an AI. Both are kept in this browser. */
@Injectable({ providedIn: 'root' })
export class Setup {
  private readonly ai = inject(AiSource);

  readonly text = signal('');
  readonly hasAi = signal(false);

  constructor() {
    this.refresh();
  }

  /** Looks again, because the person may have changed it on Find jobs in another tab. Says whether something is different now. */
  refresh(): boolean {
    const text = loadSaved()?.resume.text ?? '';
    const hasAi = this.usable();
    const changed = text !== this.text() || hasAi !== this.hasAi();
    this.text.set(text);
    this.hasAi.set(hasAi);
    return changed;
  }

  private usable(): boolean {
    try {
      return this.ai.get() !== null;
    } catch {
      return false; // an address that cannot be used counts as not set up
    }
  }
}
