import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';

/** A question the form filler could not answer on its own (Phase 3). */
export interface FormAsk {
  id: string;
  questionText: string;
  kind: string;
  options: string[];
  required: boolean;
  sensitivity: 'normal' | 'high';
  suggestedScope: 'global' | 'company';
  expiresDays: number | null;
  suggestion: string | null;
  reason: string;
  status: 'open' | 'answered';
  answer: string | null;
}

export interface FillField {
  label: string;
  kind: string;
  required: boolean;
  action: 'fill' | 'ask' | 'blank' | 'leave';
  value: string | null;
  source: string;
  reason: string;
  ok: boolean | null;
  detail: string;
}

/** The latest fill run: what Nana filled, from where, and what it left for you. */
export interface FillRun {
  outcome: 'needs_input' | 'ready_to_submit' | 'manual_required';
  ats: string | null;
  url: string;
  report: { reason?: string; fields: FillField[]; counts?: Record<string, number> };
  hasScreenshot: boolean;
  createdAt: string;
}

export type Remember = 'global' | 'company' | 'no';

export interface GivenAnswer {
  askId: string;
  answer: string;
  remember: Remember;
}

export interface SavedAnswer {
  id: string;
  questionText: string;
  answer: string;
  sensitivity: 'normal' | 'high';
  scopeCompany: string | null;
  expiresAt: string | null;
  expired: boolean;
  updatedAt: string;
  lastUsedAt: string | null;
}

/** Nana fills application forms in its own browser window and never clicks Submit. */
@Injectable({ providedIn: 'root' })
export class ApplyApi {
  private readonly http = inject(HttpClient);

  fill(jobId: string, applyUrl?: string): Observable<{ status: string }> {
    return this.http.post<{ status: string }>(`/api/jobs/${encodeURIComponent(jobId)}/fill`, applyUrl ? { applyUrl } : {});
  }

  answer(jobId: string, answers: GivenAnswer[]): Observable<{ status: string; open: number }> {
    return this.http.post<{ status: string; open: number }>(`/api/jobs/${encodeURIComponent(jobId)}/answers`, { answers });
  }

  submitted(jobId: string): Observable<{ status: string }> {
    return this.http.post<{ status: string }>(`/api/jobs/${encodeURIComponent(jobId)}/submitted`, {});
  }

  screenshotUrl(jobId: string): string {
    return `/api/jobs/${encodeURIComponent(jobId)}/fill/screenshot`;
  }

  listAnswers(): Observable<SavedAnswer[]> {
    return this.http.get<SavedAnswer[]>('/api/answers');
  }

  editAnswer(id: string, answer: string): Observable<{ id: string; answer: string }> {
    return this.http.patch<{ id: string; answer: string }>(`/api/answers/${encodeURIComponent(id)}`, { answer });
  }

  deleteAnswer(id: string): Observable<{ id: string; deleted: boolean }> {
    return this.http.delete<{ id: string; deleted: boolean }>(`/api/answers/${encodeURIComponent(id)}`);
  }
}
