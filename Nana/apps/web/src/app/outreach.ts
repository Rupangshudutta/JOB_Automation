import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { describeError } from './describe-error';
import { type OutreachEmail, OutreachApi, type OutreachOverview, gmailComposeUrl, mailtoUrl } from './outreach-api';

/**
 * The daily outreach batch (design section 9.4). Each draft goes only to an address the posting
 * itself gave. Unverified addresses (free mail, other domain) stay locked until you tick them.
 */
@Component({
  selector: 'app-outreach',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './outreach.html',
  styleUrl: './outreach.css',
})
export class Outreach {
  private readonly api = inject(OutreachApi);

  protected readonly data = signal<OutreachOverview | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);
  protected readonly busy = signal<ReadonlySet<string>>(new Set());
  protected readonly confirmed = signal<ReadonlySet<string>>(new Set());
  protected readonly gmailUrl = gmailComposeUrl;
  protected readonly mailUrl = mailtoUrl;

  constructor() {
    this.load();
  }

  protected load(): void {
    this.api.overview().subscribe({
      next: (data) => this.data.set(data),
      error: (error: unknown) => this.error.set(describeError(error)),
    });
  }

  /** Verified addresses are ready; an unverified one needs your tick first. */
  protected ready(email: OutreachEmail): boolean {
    return email.domainVerified || this.confirmed().has(email.id);
  }

  protected toggleConfirmed(id: string, checked: boolean): void {
    this.confirmed.update((ids) => {
      const next = new Set(ids);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  protected resumeUrl(jobId: string): string {
    return `/api/jobs/${encodeURIComponent(jobId)}/resume/pdf`;
  }

  protected markSent(email: OutreachEmail): void {
    this.act(email, this.api.markSent(email.id), `Marked as sent to ${email.toEmail}.`);
  }

  protected skip(email: OutreachEmail): void {
    this.act(email, this.api.skip(email.id), `Skipped the email to ${email.toEmail}.`);
  }

  protected isBusy(id: string): boolean {
    return this.busy().has(id);
  }

  private act(email: OutreachEmail, request: ReturnType<OutreachApi['skip']>, message: string): void {
    if (this.isBusy(email.id)) return;
    this.setBusy(email.id, true);
    this.error.set(null);
    request.subscribe({
      next: () => {
        this.setBusy(email.id, false);
        this.notice.set(message);
        this.load();
      },
      error: (error: unknown) => {
        this.setBusy(email.id, false);
        this.error.set(describeError(error));
      },
    });
  }

  private setBusy(id: string, busy: boolean): void {
    this.busy.update((ids) => {
      const next = new Set(ids);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });
  }
}
