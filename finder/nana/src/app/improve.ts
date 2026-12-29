import { ChangeDetectionStrategy, Component, computed, inject, input, signal, viewChild } from '@angular/core';
import type { SkillQuestion } from '../../../src/agents/questions';
import { GOOD_SCORE } from '../../../src/agents/score';
import type { ApplicationDetail } from '../../../src/core/applications';
import { MAX_REQUEST_CHARS, type StoredResume } from '../../../src/core/profile-data';
import { Assistant } from './assistant';
import { describeError } from './describe-error';
import { SkillFields } from './skill-fields';

/** Two ways to a better resume for one job: answers about the missing skills, and the person's own request. */
@Component({
  selector: 'app-improve',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SkillFields],
  templateUrl: './improve.html',
  styleUrl: './form.css',
})
export class Improve {
  protected readonly assistant = inject(Assistant);

  readonly job = input.required<ApplicationDetail>();
  readonly resume = input.required<StoredResume>();

  protected readonly examples = ['Make it shorter', 'Use simpler words', 'Put the work that fits this job best first'];
  protected readonly maxLength = MAX_REQUEST_CHARS;
  protected readonly request = signal('');
  /** Skills that the request names and Nana has to ask about first. */
  protected readonly asks = signal<readonly SkillQuestion[]>([]);
  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);
  protected readonly error = computed(() => this.failed() ?? this.assistant.improveError(this.job().id));
  protected readonly working = computed(() => this.assistant.improving(this.job().id));
  protected readonly missing = computed(() => this.assistant.missing(this.job()));
  protected readonly good = computed(() => this.resume().score >= GOOD_SCORE);
  private readonly skills = viewChild<SkillFields>('skills');
  protected readonly named = viewChild<SkillFields>('named');

  protected recreate(): Promise<void> {
    return this.act(async () => {
      await this.skills()?.save();
      void this.assistant.improve(this.job(), { request: null, also: [] });
    });
  }

  protected write(text: string): void {
    this.request.set(text);
    this.asks.set([]);
  }

  protected change(): Promise<void> {
    return this.act(async () => {
      const request = this.request().trim();
      if (!request) return;
      const named = this.assistant.named(this.job(), request);
      const answered = this.named();
      if (answered) await answered.save();
      else {
        const open = named.filter((item) => !this.assistant.canUse(item.key));
        this.asks.set(open);
        if (open.length) return; // the person answers first, so that no AI tokens go into something Nana must refuse
      }
      this.asks.set([]);
      const also = named.filter((item) => this.assistant.canUse(item.key)).map((item) => item.skill);
      void this.assistant.improve(this.job(), { request, also });
    });
  }

  private async act(step: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.failed.set(null);
    try {
      await step();
    } catch (error) {
      this.failed.set(describeError(error));
    } finally {
      this.busy.set(false);
    }
  }
}
