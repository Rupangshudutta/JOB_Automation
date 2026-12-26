import { Injectable, inject } from '@angular/core';
import type { Ai } from '../../../src/agents/ai';
import { loadSettings, type ClientOptions } from '../../../src/web/llm';
import { createProvider } from '../../../src/web/provider';
import { Spending } from './spending';

/** The AI the person set up on Find jobs, or null. Its key stays in this browser: calls go straight to the provider. */
@Injectable({ providedIn: 'root' })
export class AiSource {
  private readonly spending = inject(Spending);

  get(options: ClientOptions = {}): Ai | null {
    const settings = loadSettings();
    if (settings.mode === 'none') return null;
    return this.spending.guard(createProvider(settings, { ...options, onTokens: (tokens) => this.spending.add(tokens) }));
  }
}
