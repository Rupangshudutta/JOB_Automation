import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { isSensitive, profileValues } from '../../../src/agents/form';
import { byHandSite, FORM_SITES } from '../../../src/agents/form-text';
import type { ApplicationDetail } from '../../../src/core/applications';
import type { StoredField } from '../../../src/core/profile-data';
import { Applying } from './applying';
import { Extension } from './extension';
import { safeUrl } from './format';
import { ProfileStore } from './profile-store';

interface Draft {
  value: string;
  remember: boolean;
}

/** One application, from an approved resume to a filled form: the questions, what was filled in, and the way by hand. */
@Component({
  selector: 'app-apply',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './apply.html',
  styleUrls: ['./form.css', './apply.css'],
})
export class Apply {
  private readonly applying = inject(Applying);
  private readonly extension = inject(Extension);
  private readonly store = inject(ProfileStore);

  readonly job = input.required<ApplicationDetail>();

  protected readonly safeUrl = safeUrl;
  protected readonly site = computed(() => {
    const form = this.applying.formOf(this.job());
    return form && FORM_SITES[form.site];
  });
  /** A site that forbids tools on its pages, like LinkedIn. */
  protected readonly byHandOnly = computed(() => (this.site() ? null : byHandSite(this.job().applyUrl)));
  protected readonly installed = this.extension.version;
  protected readonly old = this.extension.old;
  protected readonly doing = computed(() => this.applying.doing()[this.job().id] ?? null);
  protected readonly error = computed(() => this.applying.errors()[this.job().id] ?? null);

  private readonly fields = computed(() => this.job().form?.fields ?? []);
  protected readonly asks = computed(() => (this.job().state === 'needs_answers' ? this.fields().filter((field) => field.action === 'ask') : []));
  protected readonly filled = computed(() => this.fields().filter((field) => field.ok));
  protected readonly byHand = computed(() => this.fields().filter((field) => field.ok === false || field.action === 'leave'));
  protected readonly empty = computed(() => this.fields().filter((field) => field.action === 'blank'));

  protected readonly emptyLabels = computed(() => this.empty().map((field) => field.label).join(', '));

  /** For applying without the extension: details to copy. */
  protected readonly details = computed(() => {
    const facts = this.store.profile()?.facts;
    if (!facts) return [];
    const { full_name, email, phone, location, linkedin, github, website } = profileValues(facts);
    const own = Object.entries({ Name: full_name, Email: email, Phone: phone, Location: location, LinkedIn: linkedin, GitHub: github, Website: website });
    const saved = this.store.formAnswers().filter((item) => !item.company).map((item) => [item.question, item.answer] as const);
    return [...own, ...saved].flatMap(([label, value]) => (value ? [{ label, value }] : []));
  });
  protected readonly copied = signal<string | null>(null);

  private readonly drafts = signal<Readonly<Record<string, Draft>>>({});
  protected readonly ready = computed(() => this.asks().every((field) => !field.required || this.draft(field).value.trim()));

  constructor() {
    effect(() => {
      const job = this.job();
      untracked(() => {
        this.applying.look(job);
        if (this.extension.version() === undefined) void this.extension.isThere();
      });
    });
  }

  /** What is typed or chosen now. It starts with Nana's suggestion. Personal answers are only kept when the person says so. */
  protected draft(field: StoredField): Draft {
    return this.drafts()[field.label] ?? { value: field.suggestion ?? '', remember: !isSensitive(field.label) };
  }
  protected set(field: StoredField, change: Partial<Draft>): void {
    this.drafts.update((all) => ({ ...all, [field.label]: { ...this.draft(field), ...change } }));
  }
  protected ticked(field: StoredField, option: string): boolean {
    return this.draft(field).value.split('\n').includes(option);
  }
  protected tick(field: StoredField, option: string, on: boolean): void {
    this.set(field, { value: field.options.filter((item) => (item === option ? on : this.ticked(field, item))).join('\n') });
  }

  protected start(): void {
    void this.applying.start(this.job());
  }
  protected show(): void {
    this.applying.show(this.job().id);
  }
  protected send(): void {
    if (!this.ready()) return;
    const answers = this.asks().map((field) => ({ label: field.label, ...this.draft(field), value: this.draft(field).value.trim() }));
    void this.applying.answer(this.job(), answers.filter((item) => item.value));
  }

  protected async copy(value: string): Promise<void> {
    await navigator.clipboard.writeText(value);
    this.copied.set(value);
  }
}
