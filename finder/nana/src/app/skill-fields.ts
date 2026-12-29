import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { choiceOf, type Choice, type SkillAnswer, type SkillQuestion } from '../../../src/agents/questions';
import { ProfileStore } from './profile-store';

interface Draft {
  choice: Choice;
  detail: string;
}

/** One question for each skill: used, learning it, or no. An earlier answer is chosen already, and can be changed. */
@Component({
  selector: 'app-skill-fields',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './skill-fields.html',
  styleUrl: './form.css',
})
export class SkillFields {
  private readonly store = inject(ProfileStore);

  readonly questions = input<readonly SkillQuestion[]>([]);
  /** Keeps the choices of two sets of questions on one page apart. */
  readonly group = input('skill');

  protected readonly choices: readonly { value: Choice; label: string }[] = [
    { value: 'yes', label: "Yes, I've used it" },
    { value: 'learning', label: 'Learning it' },
    { value: 'no', label: 'No' },
  ];
  private readonly drafts = signal<Readonly<Record<string, Draft>>>({});

  /** What is chosen now, for every question that has a choice. */
  readonly answers = computed(() =>
    this.questions().flatMap((item): SkillAnswer[] => {
      const draft = this.draft(item);
      if (!draft) return [];
      const has = draft.choice === 'yes';
      return [{ key: item.key, skill: item.skill, has, ...(draft.choice === 'learning' && { learning: true }), detail: (has && draft.detail.trim()) || null }];
    }),
  );

  protected earlier(key: string): SkillAnswer | undefined {
    return this.store.answers().find((answer) => answer.key === key);
  }

  /** An earlier answer, or yes for a skill that was typed on Find jobs, until the person chooses. */
  protected draft({ key, likely }: SkillQuestion): Draft | null {
    const earlier = this.earlier(key);
    return this.drafts()[key] ?? (earlier ? { choice: choiceOf(earlier), detail: earlier.detail ?? '' } : likely ? { choice: 'yes', detail: '' } : null);
  }

  protected choose(item: SkillQuestion, choice: Choice): void {
    this.set(item.key, { choice, detail: this.draft(item)?.detail ?? '' });
  }

  protected describe(item: SkillQuestion, detail: string): void {
    this.set(item.key, { choice: 'yes', detail });
  }

  private set(key: string, draft: Draft): void {
    this.drafts.update((all) => ({ ...all, [key]: draft }));
  }

  /** Saves what is new or different. */
  async save(): Promise<void> {
    const changed = this.answers().filter((answer) => {
      const earlier = this.earlier(answer.key);
      return !earlier || choiceOf(earlier) !== choiceOf(answer) || earlier.detail !== answer.detail;
    });
    if (changed.length) await this.store.answer(changed);
  }
}
