import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { FormAsk } from './apply-api';
import { ApplyPanel } from './apply-panel';
import { Answers } from './answers';
import type { JobDetail } from './jobs-api';

function job(overrides: Partial<JobDetail> = {}): JobDetail {
  return {
    id: 'j1', title: 'Salesforce Developer', companyName: 'Acme', location: null, remoteType: 'remote',
    locationEligibility: 'eligible', source: 'himalayas', url: 'https://himalayas.app/companies/acme/jobs/sf',
    experienceMin: null, experienceMax: null, postedAt: null, firstSeenAt: '2026-11-09T10:00:00Z', filteredOut: null,
    keywordScore: 80, llmScore: null, score: 80, status: 'ready_to_apply', descriptionMd: null, notes: null, matches: [],
    formUrl: 'https://himalayas.app/companies/acme/jobs/sf', fillable: false, asks: [], fill: null, ...overrides,
  };
}

function ask(overrides: Partial<FormAsk> = {}): FormAsk {
  return {
    id: 'q1', questionText: 'Expected salary (INR)', kind: 'text', options: [], required: true, sensitivity: 'high',
    suggestedScope: 'global', expiresDays: null, suggestion: '12 LPA', status: 'open', answer: null,
    reason: 'Sensitive question: Nana asks before reusing your saved answer.', ...overrides,
  };
}

describe('ApplyPanel', () => {
  let http: HttpTestingController;

  async function start(detail: JobDetail) {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(ApplyPanel);
    fixture.componentRef.setInput('job', detail);
    const changed: (string | null)[] = [];
    fixture.componentInstance.changed.subscribe((message) => changed.push(message));
    fixture.detectChanges();
    await fixture.whenStable();
    return { fixture, el: fixture.nativeElement as HTMLElement, changed };
  }

  const button = (el: HTMLElement, text: string) =>
    Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.includes(text)) as HTMLButtonElement;

  afterEach(() => http.verify());

  it('asks for the employer form address when the job link is an aggregator page', async () => {
    const { fixture, el, changed } = await start(job());
    expect(el.textContent).toContain('himalayas.app, which Nana cannot fill');
    const fill = button(el, 'Fill the application form');
    expect(fill.disabled).toBe(true);

    const input = el.querySelector<HTMLInputElement>('input[type=url]')!;
    input.value = 'https://job-boards.greenhouse.io/acme/jobs/1';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(fill.disabled).toBe(false);
    fill.click();
    const request = http.expectOne('/api/jobs/j1/fill');
    expect(request.request.body).toEqual({ applyUrl: 'https://job-boards.greenhouse.io/acme/jobs/1' });
    request.flush({ status: 'filling' });
    expect(changed[0]).toContain('never clicks Submit');
  });

  it('shows the questions, prefilled with your saved answer, and sends what you choose to remember', async () => {
    const visa = ask({ id: 'q2', questionText: 'Visa sponsorship?', kind: 'select', options: ['Yes', 'No'], sensitivity: 'normal',
                       suggestion: null, reason: 'New question.' });
    const { fixture, el } = await start(job({ status: 'needs_input', asks: [ask(), visa] }));
    expect(el.textContent).toContain('asks 2 questions');
    expect(el.textContent).toContain('sensitive');
    expect(el.querySelector<HTMLInputElement>('input[type=text]')!.value).toBe('12 LPA');
    const save = button(el, 'Save answers and continue');
    expect(save.disabled).toBe(true); // the visa question is required and still empty

    const select = el.querySelector<HTMLSelectElement>('select[aria-label="Visa sponsorship?"]')!;
    select.value = 'No';
    select.dispatchEvent(new Event('change'));
    const remember = el.querySelectorAll<HTMLSelectElement>('.remember select')[1]!;
    remember.value = 'company';
    remember.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(save.disabled).toBe(false);
    save.click();
    const request = http.expectOne('/api/jobs/j1/answers');
    expect(request.request.body).toEqual({ answers: [
      { askId: 'q1', answer: '12 LPA', remember: 'global' },
      { askId: 'q2', answer: 'No', remember: 'company' },
    ] });
    request.flush({ status: 'filling', open: 0 });
  });

  it('after filling, tells you to submit yourself and lists what to check', async () => {
    const { el } = await start(job({
      status: 'ready_to_submit', fillable: true, formUrl: 'https://jobs.lever.co/acme/1/apply',
      fill: { outcome: 'ready_to_submit', ats: 'lever', url: 'https://jobs.lever.co/acme/1/apply', hasScreenshot: true,
              createdAt: '2026-11-09T10:00:00Z', report: { fields: [
                { label: 'Email', kind: 'text', required: true, action: 'fill', value: 'a@b.c', source: 'your profile (email)', reason: '', ok: true, detail: '' },
                { label: 'I agree to updates', kind: 'checkbox', required: false, action: 'leave', value: null, source: '',
                  reason: 'Nana never ticks these', ok: null, detail: '' },
              ] } },
    }));
    expect(el.textContent).toContain('Nana never clicks Submit');
    expect(el.textContent).toContain('I agree to updates');
    expect(el.querySelector('a[href="/api/jobs/j1/fill/screenshot"]')).not.toBeNull();
    button(el, 'I submitted it').click();
    http.expectOne('/api/jobs/j1/submitted').flush({ status: 'submitted' });
  });
});

describe('Answers', () => {
  it('lists saved answers and forgets one on request', async () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(Answers);
    fixture.detectChanges();
    http.expectOne('/api/answers').flush([{ id: 'a1', questionText: 'Notice period?', answer: '30 days', sensitivity: 'high',
      scopeCompany: null, expiresAt: null, expired: true, updatedAt: '2026-11-09T10:00:00Z', lastUsedAt: null }]);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('30 days');
    expect(el.textContent).toContain('out of date');
    Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.includes('Forget'))!.click();
    http.expectOne({ method: 'DELETE', url: '/api/answers/a1' }).flush({ id: 'a1', deleted: true });
    http.expectOne('/api/answers').flush([]);
    http.verify();
  });
});
