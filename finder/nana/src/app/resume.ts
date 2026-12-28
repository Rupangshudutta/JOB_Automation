import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { bulletSources, describeProblem, parseContact, redact, toFactStore, type Contact, type FactStore } from '../../../src/agents/facts';
import type { SavedAnswer } from '../../../src/agents/form';
import { addBullet, readResume, setValue, tidy, type ReadResume } from '../../../src/agents/read-resume';
import { sha256Hex } from '../../../src/core/text';
import { AiSource } from './ai-source';
import { Assistant } from './assistant';
import { describeError } from './describe-error';
import { FactsView } from './facts-view';
import { timeAgo } from './format';
import { ProfileStore } from './profile-store';
import { Setup } from './setup';

/** One line the person has to settle. */
interface Open {
  sentence: string;
  text: string;
  /** For a line that was left out: the entry to put it under, or -1 to leave it out. */
  under: number;
}

/**
 * Reads the resume once, shows what could not be matched word for word, and saves the facts the person agrees with.
 * From then on the page has no resume card. What is saved, and the account put inside this element, are in a drawer.
 */
@Component({
  selector: 'app-resume',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FactsView],
  templateUrl: './resume.html',
  styleUrl: './form.css',
  host: { '(window:focus)': 'lookAgain()' },
})
export class Resume {
  private readonly ai = inject(AiSource);
  private readonly assistant = inject(Assistant);
  private readonly setup = inject(Setup);
  protected readonly store = inject(ProfileStore);
  protected readonly timeAgo = timeAgo;

  /** The resume's text as Find jobs keeps it in this browser. */
  protected readonly text = this.setup.text;
  private readonly source = signal('');
  protected readonly contact = signal<Contact>({ name: '', location: null, phone: null, email: null, links: [] });
  protected readonly hasAi = this.setup.hasAi;

  protected readonly again = signal(false);
  protected readonly progress = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly result = signal<ReadResume | null>(null);
  protected readonly open = signal<Open[]>([]);
  protected readonly saving = signal(false);
  private stopReading: AbortController | null = null;
  private readonly drawer = viewChild.required<ElementRef<HTMLDialogElement>>('drawer');

  /** Find jobs has another resume than the one Nana read. */
  protected readonly newer = computed(() => {
    const profile = this.store.profile();
    return Boolean(profile && this.source() && profile.source !== this.source());
  });
  protected readonly canStart = computed(() => Boolean(this.contact().name.trim() && this.contact().email?.includes('@')));

  constructor() {
    this.setup.refresh();
    effect(() => {
      const text = this.text();
      if (!text) return untracked(() => this.source.set(''));
      untracked(() => this.contact.set(parseContact(text)));
      void sha256Hex(text).then((hash) => text === this.text() && this.source.set(hash));
    });
  }

  show(): void {
    this.drawer().nativeElement.showModal();
  }

  /** Back from another tab, where Find jobs may have a resume or an AI now. What Nana is reading stays as it is. */
  protected lookAgain(): void {
    if (this.progress() === null && !this.result() && this.setup.refresh()) void this.assistant.run();
  }

  protected setContact(field: 'name' | 'email' | 'phone' | 'location', value: string): void {
    this.contact.update((contact) => ({ ...contact, [field]: field === 'name' ? value : value.trim() || null }));
  }

  protected async readAgain(): Promise<void> {
    this.error.set(null);
    this.result.set(null);
    this.progress.set('Asking your AI.');
    this.stopReading = new AbortController();
    try {
      let step = '';
      const show = (detail: string): void => this.progress.set([step, detail].filter(Boolean).join(' '));
      const ai = this.ai.get({ signal: this.stopReading.signal, onProgress: (detail) => show(`It is ${detail}.`) });
      if (!ai) throw new Error('Set up an AI on Find jobs first.');
      const contact = { ...this.contact(), name: this.contact().name.trim() };
      const result = await readResume(ai, this.text(), contact, (sentence) => {
        step = sentence;
        show('');
      });
      this.open.set(result.problems.map((problem) => ({ sentence: describeProblem(problem), text: problem.value, under: -1 })));
      this.result.set(result);
    } catch (error) {
      this.error.set(describeError(error));
    } finally {
      this.progress.set(null);
    }
  }

  protected stop(): void {
    this.stopReading?.abort();
  }

  protected settle(index: number, values: Partial<Open>): void {
    this.open.update((all) => all.map((item, at) => (at === index ? { ...item, ...values } : item)));
  }

  /** The facts with the person's own corrections in them. */
  protected facts({ raw, problems }: ReadResume): FactStore {
    let result = raw;
    problems.forEach((problem, index) => {
      if (problem.kind === 'changed') result = setValue(result, problem.path, this.open()[index]!.text.trim() || null);
    });
    result = tidy(result); // entries keep their places, so the choices below still point at the right ones
    const source = redact(this.text(), this.contact());
    problems.forEach((problem, index) => {
      const { text, under } = this.open()[index]!;
      if (problem.kind === 'missing' && under >= 0 && text.trim()) result = addBullet(result, under, text.trim(), source);
    });
    return toFactStore(result, { ...this.contact(), name: this.contact().name.trim() });
  }

  protected lineCount(facts: FactStore): number {
    return bulletSources(facts).size;
  }

  protected async save(result: ReadResume): Promise<void> {
    if (this.saving()) return;
    this.saving.set(true);
    this.error.set(null);
    try {
      await this.store.save(this.facts(result), this.source());
      this.result.set(null);
      this.again.set(false);
    } catch (error) {
      this.error.set(describeError(error));
      return;
    } finally {
      this.saving.set(false);
    }
    await this.assistant.recheck();
    await this.assistant.run();
  }

  protected forget(key: string): Promise<void> {
    return this.change(() => this.store.forget(key));
  }
  protected forgetFormAnswer(item: SavedAnswer): Promise<void> {
    return this.change(() => this.store.forgetFormAnswer(item));
  }

  private async change(step: () => Promise<void>): Promise<void> {
    try {
      await step();
    } catch (error) {
      this.error.set(describeError(error));
    }
  }
}
