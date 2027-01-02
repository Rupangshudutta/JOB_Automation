import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { addressOwner } from '../../../src/agents/contact';
import type { ApplicationDetail } from '../../../src/core/applications';
import type { StoredEmail } from '../../../src/core/profile-data';
import { hunterKey, saveHunterKey } from '../../../src/web/hunter-key';
import { AiSource } from './ai-source';
import { describeError } from './describe-error';
import { Emails } from './emails';
import { Gmail } from './gmail';

/** The email to a hiring contact: who, why this address, the text to change, and the two ways to send it yourself. */
@Component({
  selector: 'app-email',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './email.html',
  styleUrls: ['./form.css', './apply.css'],
})
export class Email {
  private readonly ai = inject(AiSource);
  private readonly emails = inject(Emails);
  protected readonly gmail = inject(Gmail);

  readonly job = input.required<ApplicationDetail>();
  /** The email is different now, so the page should read the job again. */
  readonly changed = output<void>();

  protected readonly stored = computed(() => this.job().email);
  protected readonly to = linkedSignal(() => this.stored()?.to ?? '');
  protected readonly subject = linkedSignal(() => this.stored()?.subject ?? '');
  protected readonly body = linkedSignal(() => this.stored()?.body ?? '');
  /** Worked out here and not read from what was stored, so that an email from before a rule changed gets the right warning too. */
  protected readonly owner = computed(() => addressOwner(this.stored()?.to ?? '', this.stored()?.foundIn ?? null, this.job()));
  protected readonly domain = computed(() => (this.stored()?.to ?? '').split('@').at(-1)!);
  protected readonly doing = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly hasKey = signal(hunterKey() !== '');

  constructor() {
    this.gmail.prepare();
  }

  protected look(): Promise<void> {
    return this.run('Looking for an address and writing the email.', () => this.emails.prepare(this.job(), this.ai.get()));
  }

  protected useKey(key: string): Promise<void> | void {
    const clean = key.trim();
    if (!clean) return;
    saveHunterKey(clean);
    this.hasKey.set(true);
    return this.look();
  }

  protected forgetKey(): void {
    saveHunterKey('');
    this.hasKey.set(false);
  }

  /** Writes the email, new or again, to the address that is there now. */
  protected write(): Promise<void> {
    return this.run('Writing the email.', () => this.emails.write(this.job(), this.ai.get(), this.addressed()));
  }

  protected toGmail(): Promise<void> {
    return this.run('Making the draft. Google may ask you for permission.', () => this.emails.toGmail(this.job(), this.edited()));
  }

  protected toFile(): Promise<void> {
    return this.run('Making the file.', async () => {
      const { name, blob } = await this.emails.toFile(this.job(), this.edited());
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    });
  }

  /** Who it goes to. An address that the person typed is not the one Nana found, so nothing about that one is kept. */
  private addressed(): StoredEmail {
    const stored = this.stored();
    return stored && stored.to === this.to().trim() ? stored : this.emails.toTyped(this.to(), this.job());
  }

  private edited(): StoredEmail {
    const { subject, body, byAi, writtenAt } = { ...this.stored()!, subject: this.subject().trim(), body: this.body().trim() };
    return { ...this.addressed(), subject, body, byAi, writtenAt, note: null };
  }

  private async run(what: string, step: () => Promise<unknown>): Promise<void> {
    if (this.doing()) return; // a second click while the first is running
    this.doing.set(what);
    this.error.set(null);
    try {
      await step();
      this.changed.emit();
    } catch (error) {
      this.error.set(describeError(error));
    } finally {
      this.doing.set(null);
    }
  }
}
