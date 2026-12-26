import { HttpClient } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { FactStore } from '../../../src/agents/facts';
import type { SavedAnswer } from '../../../src/agents/form';
import type { SkillAnswer } from '../../../src/agents/questions';
import type { AboutMe, StoredProfile, WrittenEmail } from '../../../src/core/profile-data';

/** What Nana knows about the person: the resume it has read, and their answers about skills. */
@Injectable({ providedIn: 'root' })
export class ProfileStore {
  private readonly http = inject(HttpClient);

  readonly loaded = signal(false);
  readonly profile = signal<StoredProfile | null>(null);
  readonly answers = signal<SkillAnswer[]>([]);
  /** Answers for application forms. */
  readonly formAnswers = signal<SavedAnswer[]>([]);
  /** The emails that were written, so that no address gets two. */
  readonly emails = signal<WrittenEmail[]>([]);

  /** Another person may sign in on this page after this one. */
  clear(): void {
    this.loaded.set(false);
    this.profile.set(null);
    this.answers.set([]);
    this.formAnswers.set([]);
    this.emails.set([]);
  }

  async load(): Promise<void> {
    const about = await firstValueFrom(this.http.get<AboutMe>('/api/nana/about'));
    this.profile.set(about.profile);
    this.answers.set(about.answers);
    this.formAnswers.set(about.formAnswers);
    this.emails.set(about.emails);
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

  /** One email for each job. Without an address or a text, there is none. */
  noteEmail(email: WrittenEmail): void {
    this.emails.update((all) => [...all.filter((item) => item.application !== email.application), ...(email.to ? [email] : [])]);
  }

  async saveFormAnswers(answers: Omit<SavedAnswer, 'updatedAt'>[]): Promise<void> {
    await firstValueFrom(this.http.put('/api/nana/form-answers', { answers }));
    const changed = new Set(answers.map(formKey));
    this.formAnswers.update((all) => [...all.filter((item) => !changed.has(formKey(item))), ...answers.map((item) => ({ ...item, updatedAt: Date.now() }))]);
  }

  async forgetFormAnswer({ key, company }: Pick<SavedAnswer, 'key' | 'company'>): Promise<void> {
    await firstValueFrom(this.http.post('/api/nana/form-answers/forget', { key, company }));
    this.formAnswers.update((all) => all.filter((item) => formKey(item) !== formKey({ key, company })));
  }
}

const formKey = ({ key, company }: Pick<SavedAnswer, 'key' | 'company'>): string => `${company} ${key}`;
