import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import type { Ai } from '../../../src/agents/ai';
import type { ApplicationDetail } from '../../../src/core/applications';
import { save } from '../../../src/web/saved';
import { AiSource } from './ai-source';
import { Jobs } from './jobs';
import { Resume } from './resume';

const TEXT = `Asha Rao
Kolkata | asha@example.com | +91 98765 43210
Salesforce Developer
EXPERIENCE
Salesforce Developer, Acme  Sept 2025 - Present
• Built the quote approval workflow in Apex.
LANGUAGES
• English and Bengali
`;
const READ = {
  headline: 'Salesforce Developer',
  summary: '',
  skillGroups: [],
  entries: [{ kind: 'job', title: 'Salesforce Developer', organization: 'Acme', dates: 'Sept 2025 - Present', start: '2025-09', groups: [{ bullets: ['Built the quote approval workflow in Apex.', 'Led a team of forty people.'] }] }],
};

/** Answers a resume with READ, a second look with the same wrong line, and a posting with one skill. */
class StandInAi implements Ai {
  readonly local = false;
  readonly asked: string[] = [];
  contextTokens = (): Promise<null> => Promise.resolve(null);
  completeJson: Ai['completeJson'] = (_system, user, schema) => {
    this.asked.push(user);
    const answer = user.includes('VALUES:') ? { fixes: [] } : user.startsWith('RESUME:') ? READ : { keywords: [{ term: 'Kubernetes', must: true }] };
    return Promise.resolve(schema.parse(answer));
  };
}

describe('The resume and the questions', () => {
  let http: HttpTestingController;
  let ai: StandInAi | null;
  let page: HTMLElement;
  let fixture: ComponentFixture<unknown>;

  const text = (): string => page.textContent!.replace(/\s+/g, ' ');
  const settle = async (): Promise<void> => {
    for (let round = 0; round < 3; round++) await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  };
  const press = async (label: string): Promise<void> => {
    const button = [...page.querySelectorAll('button')].find((item) => item.textContent?.trim().startsWith(label));
    expect(button, `the button "${label}"`).toBeDefined();
    button!.click();
    await settle();
  };
  const type = (selector: string, value: string): void => {
    const field = page.querySelector<HTMLInputElement>(selector)!;
    field.value = value;
    field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input'));
  };

  function saveResume(resume = TEXT): void {
    save({
      version: 1, resume: { name: 'r.pdf', text: resume },
      draft: { headline: null, targetRoles: [], skills: [], totalYears: 1, seniority: null, homeCountry: 'IN' },
      fields: { headline: 'Salesforce Developer', years: '1', roles: '', skills: 'Apex' },
      search: { mode: 'auto', text: '', where: [], how: [], unclear: false, days: '' },
    });
  }
  /** Both parts of the page, as App shows them. */
  async function start(jobs: ApplicationDetail[] = [], about: object = { profile: null, answers: [] }): Promise<void> {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), { provide: AiSource, useValue: { get: () => ai } }] });
    http = TestBed.inject(HttpTestingController);
    const lists = TestBed.createComponent(Jobs);
    fixture = TestBed.createComponent(Resume);
    page?.remove();
    page = document.body.appendChild(document.createElement('div')); // forms and radio buttons only work inside the document
    page.append(fixture.nativeElement as Node, lists.nativeElement as Node);
    TestBed.tick();
    http.expectOne('/api/nana/applications').flush({ applications: jobs });
    http.expectOne('/api/nana/about').flush(about);
    await settle();
  }

  beforeEach(() => {
    localStorage.clear();
    ai = new StandInAi();
  });
  afterEach(() => http.verify());

  it('says what is missing before it can start', async () => {
    await start();
    expect(text()).toContain('Add your resume first');
    TestBed.resetTestingModule();
    saveResume();
    ai = null;
    await start([{ state: 'rejected' } as ApplicationDetail]); // a job, so that no search starts
    expect(text()).toContain('Set up an AI first');
  });

  it('reads the resume, lets the person settle the rest, and saves only what they agreed with', async () => {
    saveResume();
    await start([{ state: 'rejected' } as ApplicationDetail]);
    expect(page.querySelector<HTMLInputElement>('input')!.value).toBe('Asha Rao');
    type('input', 'Asha R. Rao');
    await settle();
    await press('Read my resume');
    expect(text()).toContain('Please settle these 2 lines');
    expect(ai!.asked[0]).not.toContain('asha@example.com');

    const lines = [...page.querySelectorAll('textarea')];
    expect(lines.map((line) => line.value)).toEqual(['Led a team of forty people.', 'English and Bengali']);
    type('textarea', ''); // the invented line goes
    type('fieldset select', '0'); // the lost one belongs to the job
    await settle();
    await press('Save to my account');
    const request = http.expectOne('/api/nana/profile');
    expect(request.request.body.source).toMatch(/^[a-f0-9]{64}$/);
    expect(request.request.body.facts).toMatchObject({
      contact: { name: 'Asha R. Rao', email: 'asha@example.com' },
      entries: [{ id: 'j1', groups: [{ bullets: [{ text: 'Built the quote approval workflow in Apex.' }, { text: 'English and Bengali' }] }] }],
    });
    request.flush({ saved: true });
    await settle();
    expect(text()).toContain('Asha R. Rao. Jobs and projects: 1. Lines: 2.');
  });

  it('shows the next person nothing of the one before', async () => {
    saveResume();
    const facts = { contact: { name: 'Asha', location: null, phone: null, email: 'a@b.c', links: [] }, headline: null, summary: 'Apex', skillGroups: [], entries: [], education: [], certifications: [], confirmed: [] };
    await start([{ state: 'rejected' } as ApplicationDetail], { profile: { facts, source: 'a'.repeat(64), updatedAt: 1 }, answers: [] });
    expect(text()).toContain('Asha. Jobs and projects');
    TestBed.createComponent(Jobs); // signed in again: the lists start anew
    TestBed.tick();
    await settle();
    expect(text()).not.toContain('Asha. Jobs and projects');
    http.expectOne('/api/nana/applications').flush({ applications: [{ state: 'rejected' }] });
    http.expectOne('/api/nana/about').flush({ error: 'Please sign in.' }, { status: 401, statusText: 'Unauthorized' });
    await settle();
    expect(text()).not.toContain('Asha. Jobs and projects');
  });

  it('asks once about a skill, and the answer moves the job on', async () => {
    saveResume();
    const id = '1'.padStart(32, '0');
    const job = {
      id, state: 'approved', title: 'Developer', company: 'Globex', location: null, workMode: 'remote', source: 'lever', credit: { label: 'Lever', url: 'https://lever.test' },
      url: 'https://jobs.test', applyUrl: 'https://jobs.test', score: 80, matched: [], missing: [], experienceMin: null, postedAt: null, addedAt: 1, updatedAt: 1, read: false,
      description: 'We use Kubernetes.', asks: null, history: [],
    } satisfies ApplicationDetail;
    const facts = { contact: { name: 'Asha', location: null, phone: null, email: 'a@b.c', links: [] }, headline: null, summary: 'Apex', skillGroups: [], entries: [], education: [], certifications: [], confirmed: [] };
    await start([job], { profile: { facts, source: 'a'.repeat(64), updatedAt: 1 }, answers: [] });

    http.expectOne(`/api/nana/applications/${id}`).flush(job);
    await settle();
    const saved = http.expectOne(`/api/nana/applications/${id}/keywords`);
    const asks = { keywords: [{ term: 'Kubernetes', must: true }], note: null };
    expect(saved.request.body).toEqual(asks);
    saved.flush({ saved: true });
    await settle();
    const move = http.expectOne(`/api/nana/applications/${id}/state`);
    expect(move.request.body).toEqual({ from: 'approved', to: 'questions' });
    move.flush({ state: 'questions' });
    await settle();
    expect(text()).toContain('Find jobs has a newer resume');

    await press('In progress');
    await press('Answer');
    http.expectOne(`/api/nana/applications/${id}`).flush({ ...job, state: 'questions', asks, read: true });
    await settle();
    expect(text()).toContain('Have you used Kubernetes? Required');
    page.querySelector<HTMLInputElement>('app-questions input[type=radio]')!.click();
    await settle();
    type('app-questions .wide input', 'Ran our services on it at Acme.');
    await settle();
    await press('Save my answers');
    const answers = http.expectOne('/api/nana/answers');
    expect(answers.request.body).toEqual({ answers: [{ key: 'kubernetes', skill: 'Kubernetes', has: true, detail: 'Ran our services on it at Acme.' }] });
    answers.flush({ saved: true });
    await settle();
    http.expectOne(`/api/nana/applications/${id}`).flush({ ...job, state: 'questions', asks, read: true });
    await settle();
    const back = http.expectOne(`/api/nana/applications/${id}/state`);
    expect(back.request.body).toEqual({ from: 'questions', to: 'approved' });
    back.flush({ state: 'approved' });
    await settle();
    http.expectOne(`/api/nana/applications/${id}`).flush({ ...job, asks, read: true });
    await settle();
    expect(text()).toContain('Kubernetes: yes, Ran our services on it at Acme.');
    expect(page.querySelector('app-questions')).toBeNull();
  });
});
