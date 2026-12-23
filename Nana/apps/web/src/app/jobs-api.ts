import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';
import type { FillRun, FormAsk } from './apply-api';

export type JobView = 'review' | 'approved' | 'rejected' | 'filtered';
export type Decision = 'approve' | 'reject';

export interface JobSummary {
  id: string;
  title: string;
  companyName: string;
  location: string | null;
  remoteType: string;
  locationEligibility: 'eligible' | 'ineligible' | 'unknown';
  source: string;
  url: string;
  experienceMin: number | null;
  experienceMax: number | null;
  postedAt: string | null;
  firstSeenAt: string;
  filteredOut: string | null;
  keywordScore: number | null;
  llmScore: number | null;
  score: number;
  status: string;
}

export interface JobMatch {
  scorer: string;
  score: number;
  result: Record<string, unknown>;
}

export interface ResumeBullet {
  source_id: string;
  text: string;
  source_text: string;
  changed: boolean;
}

export interface ResumeContent {
  summary: string;
  master_summary: string;
  entries: {
    entry_id: string;
    kind: 'job' | 'project';
    title: string;
    organization: string | null;
    groups: { name: string | null; bullets: ResumeBullet[] }[];
  }[];
}

export interface ResumeReport {
  ok: boolean;
  problems: string[];
  job_keywords?: string[];
  covered_after?: string[];
  not_in_resume?: string[];
}

/** The latest tailored resume for an approved job (Phase 2). */
export interface ResumeVersion {
  version: number;
  status: 'draft' | 'approved' | 'failed';
  content: ResumeContent | null;
  report: ResumeReport;
  hasPdf: boolean;
  createdAt: string;
}

export interface JobDetail extends JobSummary {
  descriptionMd: string | null;
  notes: string | null;
  matches: JobMatch[];
  resume?: ResumeVersion | null;
  /** Application addresses found in this posting's own text (Phase 4). */
  contacts?: { email: string; sentence: string; domainVerified: boolean }[];
  /** Phase 3: the form Nana fills (your pasted address, else the job's own link). */
  formUrl?: string;
  fillable?: boolean;
  asks?: FormAsk[];
  fill?: FillRun | null;
}

export interface JobList {
  view: JobView;
  count: number;
  /** Jobs matching the filters before the limit; more than `count` means the list is cut off. */
  total: number;
  jobs: JobSummary[];
}

export interface DecisionResult {
  jobId: string;
  status: string;
  previousStatus: string;
  changed: boolean;
}

export interface ListQuery {
  view: JobView;
  minScore: number;
  /** Only jobs posted in the last N hours; undefined means any time. */
  postedWithinHours?: number;
  limit?: number;
}

/** The only place that knows the API's URLs. The dev server proxies /api to the Node API. */
@Injectable({ providedIn: 'root' })
export class JobsApi {
  private readonly http = inject(HttpClient);

  list(query: ListQuery): Observable<JobList> {
    let params = new HttpParams()
      .set('view', query.view)
      .set('minScore', query.minScore)
      .set('limit', query.limit ?? 100);
    if (query.postedWithinHours !== undefined) params = params.set('postedWithinHours', query.postedWithinHours);
    return this.http.get<JobList>('/api/jobs', { params });
  }

  get(id: string): Observable<JobDetail> {
    return this.http.get<JobDetail>(`/api/jobs/${encodeURIComponent(id)}`);
  }

  decide(id: string, decision: Decision): Observable<DecisionResult> {
    return this.http.post<DecisionResult>(`/api/jobs/${encodeURIComponent(id)}/decision`, { decision });
  }

  approveResume(id: string): Observable<{ status: string; version: number }> {
    return this.http.post<{ status: string; version: number }>(`/api/jobs/${encodeURIComponent(id)}/resume/approve`, {});
  }

  regenerateResume(id: string): Observable<{ status: string }> {
    return this.http.post<{ status: string }>(`/api/jobs/${encodeURIComponent(id)}/resume/regenerate`, {});
  }

  resumePdfUrl(id: string): string {
    return `/api/jobs/${encodeURIComponent(id)}/resume/pdf`;
  }
}
