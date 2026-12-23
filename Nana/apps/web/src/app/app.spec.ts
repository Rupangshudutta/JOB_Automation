import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { App } from './app';
import type { JobDetail, JobList, JobSummary } from './jobs-api';

function job(overrides: Partial<JobSummary> = {}): JobSummary {
  return {
    id: 'job-1',
    title: 'Salesforce Developer',
    companyName: 'Acme',
    location: 'India',
    remoteType: 'remote',
    locationEligibility: 'eligible',
    source: 'himalayas',
    url: 'https://example.com/jobs/1',
    experienceMin: 2,
    experienceMax: null,
    postedAt: null,
    firstSeenAt: '2026-11-06T10:00:00Z',
    filteredOut: null,
    keywordScore: 75,
    llmScore: null,
    score: 75,
    status: 'pending_review',
    ...overrides,
  };
}

function list(jobs: JobSummary[], view: JobList['view'] = 'review', total = jobs.length): JobList {
  return { view, count: jobs.length, total, jobs };
}

describe('App', () => {
  let http: HttpTestingController;

  async function start() {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    return fixture;
  }

  function el(fixture: { nativeElement: unknown }): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  afterEach(() => http.verify());

  it('asks for the review list first and shows each job with its score and eligibility', async () => {
    const fixture = await start();
    const request = http.expectOne((r) => r.url === '/api/jobs');
    expect(request.request.params.get('view')).toBe('review');
    request.flush(list([job(), job({ id: 'job-2', title: 'Apex Developer', score: 30, locationEligibility: 'unknown' })]));
    await fixture.whenStable();

    const text = el(fixture).textContent ?? '';
    expect(text).toContain('Salesforce Developer');
    expect(text).toContain('Open to India');
    expect(text).toContain('Check location');
    expect(text).toContain('2+ years');
    expect(el(fixture).querySelectorAll('.jobs li')).toHaveLength(2);
  });

  it('approving removes the job from the list and tells you where to find it', async () => {
    const fixture = await start();
    http.expectOne((r) => r.url === '/api/jobs').flush(list([job()]));
    await fixture.whenStable();

    el(fixture).querySelector<HTMLButtonElement>('button.approve')?.click();
    const post = http.expectOne('/api/jobs/job-1/decision');
    expect(post.request.method).toBe('POST');
    expect(post.request.body).toEqual({ decision: 'approve' });
    post.flush({ jobId: 'job-1', status: 'approved', previousStatus: 'pending_review', changed: true });
    await fixture.whenStable();

    expect(el(fixture).querySelectorAll('.jobs li')).toHaveLength(0);
    expect(el(fixture).textContent).toContain('Approved: Salesforce Developer at Acme');
  });

  it('says when the list is cut off by the limit', async () => {
    const fixture = await start();
    http.expectOne((r) => r.url === '/api/jobs').flush(list([job()], 'review', 417));
    await fixture.whenStable();
    expect(el(fixture).querySelector('.status')?.textContent).toContain('Showing the top 1 of 417 jobs');
  });

  it('clears the last decision message when you switch tabs', async () => {
    const fixture = await start();
    http.expectOne((r) => r.url === '/api/jobs').flush(list([job()]));
    await fixture.whenStable();
    el(fixture).querySelector<HTMLButtonElement>('button.approve')?.click();
    http.expectOne('/api/jobs/job-1/decision').flush({ jobId: 'job-1', status: 'approved', previousStatus: 'pending_review', changed: true });
    await fixture.whenStable();
    expect(el(fixture).querySelector('.banner.ok')).not.toBeNull();

    Array.from(el(fixture).querySelectorAll<HTMLButtonElement>('[role=tab]')).find((b) => b.textContent?.includes('Approved'))?.click();
    http.expectOne((r) => r.url === '/api/jobs' && r.params.get('view') === 'approved').flush(list([], 'approved'));
    await fixture.whenStable();
    expect(el(fixture).querySelector('.banner.ok')).toBeNull();
  });

  it('a second click while the first decision is running sends nothing', async () => {
    const fixture = await start();
    http.expectOne((r) => r.url === '/api/jobs').flush(list([job()]));
    await fixture.whenStable();

    const button = el(fixture).querySelector<HTMLButtonElement>('button.reject');
    button?.click();
    button?.click();
    http.expectOne('/api/jobs/job-1/decision').flush({ jobId: 'job-1', status: 'rejected', previousStatus: 'pending_review', changed: true });
    // http.verify() in afterEach fails the test if a second request was sent
  });

  it('keeps the job and shows the API message when a decision fails', async () => {
    const fixture = await start();
    http.expectOne((r) => r.url === '/api/jobs').flush(list([job()]));
    await fixture.whenStable();

    el(fixture).querySelector<HTMLButtonElement>('button.reject')?.click();
    http.expectOne('/api/jobs/job-1/decision').flush({ message: 'Cannot move an application from submitted to rejected.' }, { status: 409, statusText: 'Conflict' });
    await fixture.whenStable();

    expect(el(fixture).querySelectorAll('.jobs li')).toHaveLength(1);
    expect(el(fixture).querySelector('.banner.error')?.textContent).toContain('from submitted to rejected');
  });

  it('explains how to start the API when it cannot be reached', async () => {
    const fixture = await start();
    http.expectOne((r) => r.url === '/api/jobs').error(new ProgressEvent('error'), { status: 0 });
    await fixture.whenStable();
    expect(el(fixture).querySelector('.banner.error')?.textContent).toContain('npm run dev');
  });

  it('ignores a slow answer for a tab you already left', async () => {
    const fixture = await start();
    const first = http.expectOne((r) => r.url === '/api/jobs'); // the review list, still loading
    Array.from(el(fixture).querySelectorAll<HTMLButtonElement>('[role=tab]')).find((b) => b.textContent?.includes('Approved'))?.click();
    const second = http.expectOne((r) => r.url === '/api/jobs' && r.params.get('view') === 'approved');

    second.flush(list([job({ id: 'job-9', title: 'Approved job', status: 'approved' })], 'approved'));
    first.flush(list([job({ id: 'job-1', title: 'Late review job' })]));
    await fixture.whenStable();

    const text = el(fixture).textContent ?? '';
    expect(text).toContain('Approved job');
    expect(text).not.toContain('Late review job');
  });

  function resumeDetail(status: string, resume: JobDetail['resume']): JobDetail {
    return { ...job({ status }), descriptionMd: 'Apex', notes: null, matches: [], resume };
  }

  async function openDetail(detail: JobDetail) {
    const fixture = await start();
    http.expectOne((r) => r.url === '/api/jobs').flush(list([job({ status: detail.status })]));
    await fixture.whenStable();
    el(fixture).querySelector<HTMLButtonElement>('button.title')?.click();
    http.expectOne('/api/jobs/job-1').flush(detail);
    await fixture.whenStable();
    return fixture;
  }

  it('shows a validated resume draft with what was reworded, and approves it', async () => {
    const fixture = await openDetail(
      resumeDetail('resume_review', {
        version: 1,
        status: 'draft',
        hasPdf: true,
        createdAt: '2026-11-09T10:00:00Z',
        report: { ok: true, problems: [], job_keywords: ['Apex', 'LWC'], covered_after: ['Apex'], not_in_resume: ['LWC'] },
        content: {
          summary: 'Salesforce Developer skilled in Apex.',
          master_summary: 'Original summary.',
          entries: [{ entry_id: 'j1', kind: 'job', title: 'Developer', organization: 'Acme', groups: [{ name: null, bullets: [
            { source_id: 'b1', text: 'Built Apex triggers.', source_text: 'Wrote Apex triggers.', changed: true },
          ] }] }],
        },
      }),
    );
    const panel = el(fixture).querySelector('.resume');
    expect(panel?.textContent).toContain('passed the truth checks');
    expect(panel?.textContent).toContain('Reworded from: Wrote Apex triggers.');
    expect(panel?.textContent).toContain('Not in your resume: LWC');
    expect(panel?.querySelector('a')?.getAttribute('href')).toBe('/api/jobs/job-1/resume/pdf');

    panel?.querySelector<HTMLButtonElement>('button.approve-resume')?.click();
    http.expectOne('/api/jobs/job-1/resume/approve').flush({ status: 'ready_to_apply', version: 1 });
    http.expectOne('/api/jobs/job-1').flush(resumeDetail('ready_to_apply', null));
    await fixture.whenStable();
    expect(el(fixture).querySelector('.banner.ok')?.textContent).toContain('Resume version 1 approved');
  });

  it('shows why a failed draft will not be used, with no approve button', async () => {
    const fixture = await openDetail(
      resumeDetail('resume_review', {
        version: 2, status: 'failed', hasPdf: false, createdAt: '2026-11-09T10:00:00Z', content: null,
        report: { ok: false, problems: ['summary mentions AWS, which is not in your resume'] },
      }),
    );
    const panel = el(fixture).querySelector('.resume');
    expect(panel?.textContent).toContain('failed the truth checks');
    expect(panel?.textContent).toContain('summary mentions AWS');
    expect(panel?.querySelector('button.approve-resume')).toBeNull();
    expect(panel?.textContent).toContain('Regenerate');
  });

  it('opens the detail panel, shows the description as plain text and never links an unsafe URL', async () => {
    const fixture = await start();
    http.expectOne((r) => r.url === '/api/jobs').flush(list([job()]));
    await fixture.whenStable();

    el(fixture).querySelector<HTMLButtonElement>('button.title')?.click();
    const detail: JobDetail = {
      ...job({ url: 'javascript:alert(1)' }),
      descriptionMd: '<img src=x onerror=alert(1)> Apex and LWC',
      notes: null,
      matches: [{ scorer: 'keyword-v1', score: 75, result: { matched: ['Apex', 'LWC'] } }],
    };
    http.expectOne('/api/jobs/job-1').flush(detail);
    await fixture.whenStable();

    const panel = el(fixture).querySelector('.detail');
    expect(panel?.textContent).toContain('<img src=x onerror=alert(1)> Apex and LWC');
    expect(panel?.querySelector('img')).toBeNull();
    expect(panel?.querySelector('a')).toBeNull();
    expect(panel?.textContent).toContain('Matched: Apex, LWC');
  });
});
