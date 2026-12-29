import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal } from '@angular/core';
import type { ResumeContent } from '../../../src/agents/draft';
import type { FactStore } from '../../../src/agents/facts';
import type { JobKeyword } from '../../../src/agents/job';
import { withAnswers } from '../../../src/agents/questions';
import { GOOD_SCORE, scoreResume } from '../../../src/agents/score';
import { leftOut, withOwnLine } from '../../../src/agents/tailor';
import type { ApplicationDetail } from '../../../src/core/applications';
import type { StoredResume } from '../../../src/core/profile-data';
import { canImprove, differences, goBackTo, keepCurrent, useProposed } from '../../../src/core/resume-versions';
import { pdfName, resumePdf } from '../../../src/web/resume-pdf';
import { Assistant } from './assistant';
import { Board } from './board';
import { describeError } from './describe-error';
import { newWords, timeAgo } from './format';
import { Improve } from './improve';
import { JobsApi } from './jobs-api';
import { ProfileStore } from './profile-store';

/**
 * The resume for one job: its score, every line that changed, the PDF, and the person's decision.
 * The buttons for the decision are in the foot of the job's panel.
 */
@Component({
  selector: 'app-tailored',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Improve, NgTemplateOutlet],
  templateUrl: './tailored.html',
  styleUrls: ['./form.css', './tailored.css'],
})
export class Tailored {
  private readonly api = inject(JobsApi);
  private readonly assistant = inject(Assistant);
  private readonly board = inject(Board);
  private readonly store = inject(ProfileStore);

  readonly job = input.required<ApplicationDetail>();
  readonly resume = input.required<StoredResume>();
  /** Something about the job is different now, so the page should read it again. */
  readonly changed = output<void>();

  readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  readonly pdf = signal<{ url: string; name: string } | null>(null);
  protected readonly newWords = newWords;
  protected readonly timeAgo = timeAgo;
  protected readonly goodScore = GOOD_SCORE;
  protected readonly good = computed(() => this.resume().score >= GOOD_SCORE);
  /** The score in a few words, with the reason when it is low. */
  protected readonly verdict = computed(() => {
    const { missing, content } = this.resume();
    if (this.good()) return 'Above 95, good to go';
    // A skill that the person added to this resume, and the job does not name, costs no points.
    const learning = content.learning?.filter((skill) => this.job().asks?.keywords.some((item) => item.term === skill)) ?? [];
    const reasons = [missing.length && `the job also asks for ${missing.join(', ')}`, learning.length && `you are still learning ${learning.join(', ')}`].filter(Boolean);
    return reasons.length ? `Not above 95, because ${reasons.join(', and ')}` : 'Not above 95';
  });
  protected readonly lines = computed(() => this.resume().content.entries.flatMap((entry) => entry.groups.flatMap((group) => group.bullets.filter((bullet) => bullet.changed))));
  protected readonly summaryChanged = computed(() => this.resume().content.summary !== this.resume().content.sourceSummary);

  /** The resume Nana knows has changed since this one was made. */
  protected readonly old = computed(() => this.store.profile()?.updatedAt !== this.resume().factsFrom);
  protected readonly dropped = computed(() => {
    const profile = this.store.profile();
    return profile && !this.old() ? leftOut(this.resume().content, profile.facts) : [];
  });
  protected readonly canEdit = computed(() => this.job().state === 'resume_ready' && !this.old() && !this.working());

  protected readonly canImprove = computed(() => canImprove(this.job().state));
  private readonly working = computed(() => this.assistant.improving(this.job().id) !== null);
  /** A new version that waits for the person's choice. */
  protected readonly proposed = computed(() => (this.canImprove() ? (this.resume().proposed ?? null) : null));
  protected readonly differences = computed(() => {
    const proposed = this.proposed();
    return proposed ? differences(this.resume().content, proposed.content) : [];
  });
  /** An email that was handed over already holds the PDF as it was then. */
  protected readonly emailGone = computed(() => this.job().state === 'ready_to_apply' && !!this.job().email?.handedOver);

  constructor() {
    effect((onCleanup) => {
      const { content } = this.proposed() ?? this.resume();
      const contact = this.store.profile()?.facts.contact;
      const { company, title } = this.job();
      let url = '';
      let gone = false;
      onCleanup(() => {
        gone = true;
        URL.revokeObjectURL(url);
        this.pdf.set(null);
      });
      if (!contact) return;
      resumePdf(content, contact).then(
        (bytes) => {
          if (gone) return;
          url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }));
          this.pdf.set({ url, name: pdfName(contact, company, title) });
        },
        (error: unknown) => this.error.set(describeError(error)),
      );
    });
  }

  /** Uses the person's own line. The score is worked out again, so it stays honest. */
  protected useMine(id: string): Promise<void> {
    return this.keep((content, facts, keywords) => withOwnLine(content, facts, keywords, this.job().title, id));
  }

  protected useMySummary(): Promise<void> {
    return this.keep((content) => ({ ...content, summary: content.sourceSummary }));
  }

  private keep(change: (content: ResumeContent, facts: FactStore, keywords: JobKeyword[]) => ResumeContent): Promise<void> {
    return this.act(async () => {
      const { asks, id, title } = this.job();
      const profile = this.store.profile();
      if (!asks || !profile) return;
      const facts = withAnswers(profile.facts, asks.keywords, this.store.answers(), this.resume().also);
      const content = change(this.resume().content, facts, asks.keywords);
      const { score, missing } = scoreResume(content, facts, asks.keywords, title);
      await this.api.saveResume(id, { ...this.resume(), content, score, missing });
    });
  }

  approve(): Promise<void> {
    return this.act(async () => void (await this.board.move(this.job(), 'ready_to_apply')));
  }

  /** The new version takes the place of the one in use, which stays among the older ones. */
  useNew(): Promise<void> {
    return this.choose(useProposed(this.resume()));
  }

  keepOld(): Promise<void> {
    return this.choose(keepCurrent(this.resume()));
  }

  protected goBack(index: number): Promise<void> {
    return this.choose(goBackTo(this.resume(), index));
  }

  private choose(resume: StoredResume): Promise<void> {
    return this.act(async () => void (await this.api.saveResume(this.job().id, resume)));
  }

  private async act(step: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await step();
    } catch (error) {
      this.error.set(describeError(error));
    } finally {
      this.busy.set(false);
      this.changed.emit();
    }
  }
}
