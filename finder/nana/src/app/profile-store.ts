import { HttpClient } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { FactStore } from '../../../src/agents/facts';
import type { SkillAnswer } from '../../../src/agents/questions';
import type { AboutMe, StoredProfile } from '../../../src/core/profile-data';

/** What Nana knows about the person: the resume it has read, and their answers about skills. */
@Injectable({ providedIn: 'root' })
export class ProfileStore {
  private readonly http = inject(HttpClient);

  readonly loaded = signal(false);
  readonly profile = signal<StoredProfile | null>(null);
  readonly answers = signal<SkillAnswer[]>([]);

  /** Another person may sign in on this page after this one. */
  clear(): void {
    this.loaded.set(false);
    this.profile.set(null);
    this.answers.set([]);
  }

  async load(): Promise<void> {
    const about = await firstValueFrom(this.http.get<AboutMe>('/api/nana/about'));
    this.profile.set(about.profile);
    this.answers.set(about.answers);
    this.loaded.set(true);
  }

  async save(facts: FactStore, source: string): Promise<void> {
    await firstValueFrom(this.http.put('/api/nana/profile', { facts, source }));
    this.profile.set({ facts, source, updatedAt: Date.now() });
  }

  async answer(answers: SkillAnswer[]): Promise<void> {
    await firstValueFrom(this.http.put('/api/nana/answers', { answers }));
    const changed = new Set(answers.map((answer) => answer.key));
    this.answers.update((all) => [...all.filter((answer) => !changed.has(answer.key)), ...answers]);
  }

  async forget(key: string): Promise<void> {
    await firstValueFrom(this.http.post('/api/nana/answers/forget', { key }));
    this.answers.update((all) => all.filter((answer) => answer.key !== key));
  }
}
