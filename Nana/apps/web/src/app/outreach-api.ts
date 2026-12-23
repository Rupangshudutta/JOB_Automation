import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';

export interface OutreachJob {
  jobId: string;
  title: string;
  companyName: string;
  url: string;
}

export interface OutreachEmail {
  id: string;
  toEmail: string;
  subject: string;
  body: string;
  domainVerified: boolean;
  status: 'draft' | 'sent' | 'skipped';
  model: string | null;
  createdAt: string;
  sentAt: string | null;
  jobs: OutreachJob[];
  evidence: string | null;
}

export interface OutreachOverview {
  dailyLimit: number;
  sentToday: number;
  drafts: OutreachEmail[];
  recent: OutreachEmail[];
}

/** Nana never sends email. It drafts; you send from Gmail or your mail app and mark it here. */
@Injectable({ providedIn: 'root' })
export class OutreachApi {
  private readonly http = inject(HttpClient);

  overview(): Observable<OutreachOverview> {
    return this.http.get<OutreachOverview>('/api/outreach');
  }

  markSent(id: string): Observable<{ status: string }> {
    return this.http.post<{ status: string }>(`/api/outreach/${encodeURIComponent(id)}/sent`, {});
  }

  skip(id: string): Observable<{ status: string }> {
    return this.http.post<{ status: string }>(`/api/outreach/${encodeURIComponent(id)}/skip`, {});
  }
}

/** Opens Gmail's compose window with everything filled in. */
export function gmailComposeUrl(email: Pick<OutreachEmail, 'toEmail' | 'subject' | 'body'>): string {
  const q = (v: string) => encodeURIComponent(v);
  return `https://mail.google.com/mail/?view=cm&fs=1&to=${q(email.toEmail)}&su=${q(email.subject)}&body=${q(email.body)}`;
}

/** Opens your default mail app (Outlook, Thunderbird, ...). */
export function mailtoUrl(email: Pick<OutreachEmail, 'toEmail' | 'subject' | 'body'>): string {
  const q = (v: string) => encodeURIComponent(v);
  return `mailto:${q(email.toEmail)}?subject=${q(email.subject)}&body=${q(email.body)}`;
}
