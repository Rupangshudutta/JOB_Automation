import { Injectable } from '@angular/core';
import type { Ai } from '../../../src/agents/ai';
import { loadSettings, type ClientOptions } from '../../../src/web/llm';
import { createProvider } from '../../../src/web/provider';

/** The AI the person set up on Find jobs, or null. Its key stays in this browser: calls go straight to the provider. */
@Injectable({ providedIn: 'root' })
export class AiSource {
  get(options: ClientOptions = {}): Ai | null {
    const settings = loadSettings();
    return settings.mode === 'none' ? null : createProvider(settings, options);
  }
}
