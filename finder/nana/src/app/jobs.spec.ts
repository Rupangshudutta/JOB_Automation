import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { STATE_NAMES, type ApplicationDetail, type ApplicationSummary } from '../../../src/core/applications';
import type { SourceCheck } from '../../../src/core/types';
import { save } from '../../../src/web/saved';
import { Jobs } from './jobs';

const BASE = '/api/nana/applications';
const id = (n: number): string => String(n).padStart(32, '0');

function job(n: number, more: Partial<ApplicationSummary> = {}): ApplicationSummary {
  return {
    id: id(n), state: 'review', title: `Developer ${n}`, company: 'Globex', location: 'Kolkata', workMode: 'remote', source: 'lever',
    credit: { label: 'Lever', url: 'https://lever.test' }, url: 'https://jobs.test/1', applyUrl: 'https://jobs.test/1/apply', score: 80, read: false, emailChecked: true,
    matched: ['Apex'], missing: ['LWC'], experienceMin: 2, postedAt: Date.now(), addedAt: Date.now(), updatedAt: Date.now(), ...more,
  };
}

describe('Jobs', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<Jobs>;

  const page = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const text = (selector = ':scope'): string => (selector === ':scope' ? page() : page().querySelector(selector))?.textContent?.replace(/\s+/g, ' ') ?? '';
  const titles = (): string[] => [...page().querySelectorAll('.jobs .title')].map((item) => item.textContent!.trim());
  const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  };
  async function press(label: string, within = ''): Promise<void> {
    const button = [...page().querySelectorAll<HTMLButtonElement>(`${within} button`)].find((item) => item.textContent?.trim().startsWith(label));
    expect(button, `the button "${label}"`).toBeDefined();
    button!.click();
    await settle();
  }
  async function start(jobs: ApplicationSummary[]): Promise<void> {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(Jobs);
    fixture.detectChanges();
    http.expectOne(BASE).flush({ applications: jobs });
    http.expectOne('/api/nana/about').flush({ profile: null, answers: [], formAnswers: [], emails: [] });
    await settle();
  }
  /** The server's answer about one job source. */
  async function asked(answer: SourceCheck): Promise<void> {
    http.expectOne('/api/nana/sources/check').flush(answer);
    await settle();
  }
  function saveProfile(): void {
    save({
      version: 1, resume: { name: 'r.pdf', text: 'x' },
      draft: { headline: 'Salesforce Developer', targetRoles: [], skills: [], totalYears: 2, seniority: 'mid', homeCountry: 'IN' },
      fields: { headline: 'Salesforce Developer', years: '2', roles: 'Salesforce Developer', skills: 'Apex, LWC' },
      search: { mode: 'auto', text: '', where: ['india'], how: ['remote'], unclear: false, days: '' },
    });
  }
  const match = (n: number, score: number, work = 1) => ({ job: { id: id(n) }, score, breakdown: { work }, matchedSkills: ['Apex'], missingSkills: [] });

  beforeEach(() => localStorage.clear());
  afterEach(() => http.verify());

  it('shows every state in some list, and the counts add up', async () => {
    await start(STATE_NAMES.map((state, n) => job(n, { state })));
    const counts = [...page().querySelectorAll('.count')].map((item) => Number(item.textContent));
    expect(counts.reduce((sum, count) => sum + count, 0)).toBe(STATE_NAMES.length);
    const seen: string[] = [];
    for (const tab of ['To review', 'In progress', 'Applied', 'Rejected']) {
      await press(tab, '.tabs');
      seen.push(...titles());
    }
    expect(seen.sort()).toEqual(STATE_NAMES.map((_, n) => `Developer ${n}`).sort());
  });

  it('approving moves the job to In progress, says so, and leads there', async () => {
    await start([job(1), job(2)]);
    await press('Approve', '.jobs');
    const request = http.expectOne(`${BASE}/${id(1)}/state`);
    expect(request.request.body).toEqual({ from: 'review', to: 'approved' });
    request.flush({ state: 'approved' });
    await settle();
    expect(titles()).toEqual(['Developer 2']);
    expect(text('.banner.ok')).toContain('Developer 1 at Globex is now in In progress. Nana has no resume to work with yet.');

    await press('Show it');
    http.expectOne(`${BASE}/${id(1)}`).flush({ ...job(1, { state: 'approved' }), description: '', asks: null, resume: null, form: null, email: null, history: [] } satisfies ApplicationDetail);
    await settle();
    expect(titles()).toEqual(['Developer 1']);
    expect(text('.jobs')).toContain('Waiting for your resume');
    expect(text('.next')).toContain('Choose it on Find jobs, then come back here.');
  });

  it('looks for jobs at once when Go with AI opened it, and only that once', async () => {
    saveProfile();
    history.replaceState(null, '', '?find');
    await start([job(9)]);
    http.expectOne('/api/search').flush({ matches: [] });
    await settle();
    http.expectOne(BASE).flush({ applications: [job(9)] });
    await settle();
    expect(text('.banner.ok')).toContain('No job fits your profile well right now.');
    expect(location.search).toBe('');
  });

  it('shows the buttons of a job on its row, and only in the panel while a job is open', async () => {
    await start([job(1), job(2)]);
    expect(page().querySelectorAll('.jobs .actions')).toHaveLength(2);
    page().querySelector<HTMLButtonElement>('.title')!.click();
    http.expectOne(`${BASE}/${id(1)}`).flush({ ...job(1), description: '', asks: null, resume: null, form: null, email: null, history: [] } satisfies ApplicationDetail);
    await settle();
    expect(page().querySelectorAll('.jobs .actions')).toHaveLength(0);
    expect(text('.steps [aria-current]')).toContain('Approve');
    await press('Reject', '.foot');
    http.expectOne(`${BASE}/${id(1)}/state`).flush({ state: 'rejected' });
    await settle();
    expect(page().querySelector('.detail')).toBeNull();
    expect(page().querySelectorAll('.jobs .actions')).toHaveLength(1);
  });

  it('ignores a second click while the first is running', async () => {
    await start([job(1)]);
    const button = page().querySelector<HTMLButtonElement>('.actions .no')!;
    button.click();
    button.click();
    http.expectOne(`${BASE}/${id(1)}/state`).flush({ state: 'rejected' }); // verify() fails if there was a second one
    await settle();
  });

  it('shows how things stand when another tab moved the job first', async () => {
    await start([job(1)]);
    await press('Reject', '.jobs');
    http.expectOne(`${BASE}/${id(1)}/state`).flush({ error: 'Nothing was changed. This job is now in: Applied.', state: 'applied' }, { status: 409, statusText: 'Conflict' });
    await settle();
    http.expectOne(BASE).flush({ applications: [job(1, { state: 'applied' })] });
    await settle();
    expect(text('.banner.error')).toContain('now in: Applied');
    expect(titles()).toEqual([]);
    await press('Applied', '.tabs');
    expect(titles()).toEqual(['Developer 1']);
  });

  it('learns from an opened job that another tab moved it', async () => {
    await start([job(1)]);
    page().querySelector<HTMLButtonElement>('.title')!.click();
    http.expectOne(`${BASE}/${id(1)}`).flush({ ...job(1, { state: 'applied' }), description: '', asks: null, resume: null, form: null, email: null, history: [] } satisfies ApplicationDetail);
    await settle(); // and verify() fails if it is asked again and again
    expect(titles()).toEqual([]);
    await press('Applied', '.tabs');
    expect(titles()).toEqual(['Developer 1']);
  });

  it('says how many jobs a filter hides, and shows them again', async () => {
    await start([job(1, { score: 90 }), job(2, { score: 40 })]);
    const select = page().querySelector<HTMLSelectElement>('.filters select')!;
    select.value = '70';
    select.dispatchEvent(new Event('change'));
    await settle();
    expect(titles()).toEqual(['Developer 1']);
    expect(text()).toContain('1 more in this list is hidden by your filters.');
    await press('Show all');
    expect(titles()).toEqual(['Developer 1', 'Developer 2']);
  });

  it('Refresh searches with the saved profile and keeps only good matches', async () => {
    await start([job(9)]);
    saveProfile();
    await press('Refresh');
    await asked({ source: 'Himalayas', answered: true, added: 4, full: false });
    expect(text()).toContain('1 of 10 done, last Himalayas');
    await asked({ source: null, answered: false, added: 0, full: false });
    const search = http.expectOne('/api/search');
    expect(search.request.body).toMatchObject({ forNana: true, mode: 'auto', where: ['india'], profile: { targetRoles: ['Salesforce Developer'], totalYears: 2 } });
    search.flush({ matches: [match(1, 88), match(2, 20), match(3, 70, 0.35)] });
    await settle();
    const added = http.expectOne((request) => request.method === 'POST' && request.url === BASE);
    expect(added.request.body.jobs.map((item: { id: string }) => item.id)).toEqual([id(1)]);
    added.flush({ added: 1, known: 0 });
    await settle();
    http.expectOne(BASE).flush({ applications: [job(9), job(1)] });
    await settle();
    expect(text('.banner.ok')).toContain('1 new job in To review. Nana asked 1 job source.');
    expect(titles()).toHaveLength(2);
  });

  it('Refresh asks ten sources at most, and still searches when the sources cannot be asked', async () => {
    await start([job(9)]);
    saveProfile();
    await press('Refresh');
    for (let n = 0; n < 10; n++) await asked({ source: `Company ${n}`, answered: n > 1, added: 0, full: false });
    http.expectOne('/api/search').flush({ matches: [] });
    await settle();
    http.expectOne(BASE).flush({ applications: [job(9)] });
    await settle();
    expect(text('.banner.ok')).toContain('Nana asked 10 job sources, and 2 did not answer.');

    await press('Refresh');
    http.expectOne('/api/nana/sources/check').flush({ error: 'x' }, { status: 500, statusText: 'x' });
    await settle();
    http.expectOne('/api/search').flush({ matches: [] });
    await settle();
    http.expectOne(BASE).flush({ applications: [job(9)] });
    await settle();
    expect(text('.banner.ok')).toContain('could not all be asked just now (0 answered)');
    expect(page().querySelector('.banner.error')).toBeNull();
  });

  it('Refresh without a profile says what to do first', async () => {
    await start([]);
    await press('Refresh');
    expect(text('.banner.error')).toContain('Add your resume on Find jobs first');
  });

  it('looks for jobs by itself on a first visit with a saved profile', async () => {
    saveProfile();
    await start([]);
    http.expectOne('/api/search').flush({ matches: [] });
    await settle();
    http.expectOne(BASE).flush({ applications: [] });
    await settle();
    expect(text('.banner.ok')).toContain('No job fits your profile well right now');
  });

  it('corrects a job that was found for an Apex that is not Salesforce', async () => {
    saveProfile();
    const wrong = job(1, { title: 'Site Reliability Engineer II', score: 79, matched: ['Apex', 'CI/CD'], missing: [], experienceMin: null });
    await start([wrong, job(2, { score: 70 })]);
    http.expectOne(`${BASE}/${id(1)}`).flush({ ...wrong, description: 'CI/CD, and events like the APEX Expo.' });
    await settle();
    const saved = http.expectOne(`${BASE}/${id(1)}/fit`);
    expect(saved.request.body).toMatchObject({ matched: [], missing: ['CI/CD'] });
    expect(saved.request.body.score).toBeLessThan(40);
    saved.flush({ saved: true });
    await settle();
    http.expectOne(BASE).flush({ applications: [job(2, { score: 70 }), { ...wrong, ...saved.request.body }] });
    await settle();
    expect(titles()).toEqual(['Developer 2', 'Site Reliability Engineer II']);
  });

  it("shows a posting as plain text, with its history, and never links an unsafe address", async () => {
    await start([job(1)]);
    page().querySelector<HTMLButtonElement>('.title')!.click();
    http.expectOne(`${BASE}/${id(1)}`).flush({
      ...job(1, { applyUrl: 'javascript:alert(1)' }), description: '<img src=x onerror=alert(1)> Apex', asks: null, resume: null,
      form: null, email: null,
      history: [{ at: Date.now(), from: null, to: 'review' }],
    } satisfies ApplicationDetail);
    await settle();
    expect(text('.detail')).toContain('<img src=x onerror=alert(1)> Apex');
    await press('History', '.views');
    expect(text('.history')).toContain('Found by Nana');
    expect(page().querySelector('.detail img')).toBeNull();
    expect([...page().querySelectorAll('.detail a')].map((link) => link.getAttribute('href'))).toEqual(['https://lever.test/']);
  });
});
