import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import type { Ai } from '../../../src/agents/ai';
import type { ApplicationDetail } from '../../../src/core/applications';
import type { StoredResume } from '../../../src/core/profile-data';
import { save } from '../../../src/web/saved';
import { AiSource } from './ai-source';
import { Jobs } from './jobs';
import { Resume } from './resume';
import { Spending } from './spending';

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

const TAILORED = { summary: 'Developer who runs services on Kubernetes.', bullets: [{ id: 'j1g1b1', text: 'Built the approval workflow for quotes in Apex.' }], skillsFirst: [] };

/** Answers a resume with READ, a second look with the same wrong line, a posting with one skill, and a job with one reworded line. */
class StandInAi implements Ai {
  readonly local = false;
  readonly asked: string[] = [];
  fail = '';
  contextTokens = (): Promise<null> => Promise.resolve(null);
  completeJson: Ai['completeJson'] = (_system, user, schema) => {
    this.asked.push(user);
    if (this.fail) return Promise.reject(new Error(this.fail));
    const answer = user.includes('VALUES:') ? { fixes: [] } : user.startsWith('RESUME:') ? READ : user.startsWith('JOB:') ? TAILORED : { keywords: [{ term: 'Kubernetes', must: true }] };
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
  async function start(jobs: ApplicationDetail[] = [], about: object = { profile: null, answers: [], formAnswers: [], emails: [] }): Promise<void> {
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
    await start([{ state: 'rejected' } as ApplicationDetail], { profile: { facts, source: 'a'.repeat(64), updatedAt: 1 }, answers: [], formAnswers: [], emails: [] });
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

  const id = '1'.padStart(32, '0');
  const asks = { keywords: [{ term: 'Kubernetes', must: true }], note: null };
  const job = {
    id, state: 'approved', title: 'Developer', company: 'Globex', location: null, workMode: 'remote', source: 'lever', credit: { label: 'Lever', url: 'https://lever.test' },
    url: 'https://jobs.test', applyUrl: 'https://jobs.test', score: 80, matched: [], missing: [], experienceMin: null, postedAt: null, addedAt: 1, updatedAt: 1, read: false, emailChecked: true,
    description: 'We use Kubernetes.', asks: null, resume: null, form: null, email: null, history: [],
  } satisfies ApplicationDetail;
  const facts = {
    contact: { name: 'Asha', location: null, phone: null, email: 'a@b.c', links: [] }, headline: null, summary: 'Developer.', skillGroups: [], education: [], certifications: [], confirmed: [],
    entries: [{ id: 'j1', kind: 'job', title: 'Salesforce Developer', organization: 'Acme', location: null, dates: null, start: null, groups: [{ id: 'j1g1', name: null, subtitle: null, bullets: [{ id: 'j1g1b1', text: 'Built the quote approval workflow in Apex.' }] }] }],
  };
  const yes = { key: 'kubernetes', skill: 'Kubernetes', has: true, detail: 'Ran our services on it at Acme.' };
  const known = (answers: object[]): object => ({ profile: { facts, source: 'a'.repeat(64), updatedAt: 1 }, answers, formAnswers: [], emails: [] });
  const expectMove = async (from: string, to: string): Promise<void> => {
    const move = http.expectOne(`/api/nana/applications/${id}/state`);
    expect(move.request.body).toEqual({ from, to });
    move.flush({ state: to });
    await settle();
  };
  const giveDetail = async (more: Partial<ApplicationDetail>): Promise<void> => {
    http.expectOne(`/api/nana/applications/${id}`).flush({ ...job, ...more });
    await settle();
  };

  it('asks once about a skill, and the answer moves the job on', async () => {
    saveResume();
    await start([job], known([]));
    await giveDetail({});
    const saved = http.expectOne(`/api/nana/applications/${id}/keywords`);
    expect(saved.request.body).toEqual(asks);
    saved.flush({ saved: true });
    await settle();
    await giveDetail({ asks, read: true });
    await expectMove('approved', 'questions');
    expect(text()).toContain('Find jobs has a newer resume');

    await press('In progress');
    await press('Answer');
    await giveDetail({ state: 'questions', asks, read: true });
    expect(text()).toContain('Have you used Kubernetes? Required');
    page.querySelector<HTMLInputElement>('app-questions input[type=radio]')!.click();
    await settle();
    type('app-questions .wide input', yes.detail);
    await settle();
    await press('Save my answers');
    const answers = http.expectOne('/api/nana/answers');
    expect(answers.request.body).toEqual({ answers: [yes] });
    ai!.fail = 'The provider is busy.'; // the next step is another test's
    answers.flush({ saved: true });
    await settle();
    await giveDetail({ state: 'questions', asks, read: true });
    await expectMove('questions', 'approved');
    for (const request of http.match(`/api/nana/applications/${id}`)) request.flush({ ...job, asks, read: true });
    await settle();
    expect(text()).toContain('Kubernetes: yes, Ran our services on it at Acme.');
    expect(page.querySelector('app-questions')).toBeNull();
    await expectMove('approved', 'tailoring');
    await expectMove('tailoring', 'approved'); // back, because the AI failed
    for (const request of http.match(`/api/nana/applications/${id}`)) request.flush({ ...job, asks, read: true });
    await settle();
    expect(text()).toContain('Developer at Globex: The provider is busy.');
  });

  it('tailors a job that is ready, shows each changed line, and keeps what the person decides', async () => {
    URL.createObjectURL = () => 'blob:pdf';
    URL.revokeObjectURL = () => undefined;
    saveResume();
    await start([{ ...job, asks, read: true }], known([yes]));
    await giveDetail({ asks, read: true });
    await expectMove('approved', 'tailoring');
    const saved = http.expectOne(`/api/nana/applications/${id}/resume`);
    const resume = saved.request.body as StoredResume;
    expect(resume).toMatchObject({ tailored: true, rounds: 1, factsFrom: 1, missing: [], content: { summary: TAILORED.summary, additional: ['Kubernetes: Ran our services on it at Acme.'] } });
    saved.flush({ saved: true });
    await settle();
    await expectMove('tailoring', 'resume_ready');

    await press('In progress');
    await press('Check resume');
    await giveDetail({ state: 'resume_ready', asks, resume, read: true });
    // The PDF library loads and works in the background, which takes seconds on a busy computer.
    await vi.waitFor(() => expect(page.querySelector('app-tailored a')?.getAttribute('href')).toBe('blob:pdf'), { timeout: 20_000 });
    expect(text()).toContain(`${resume.score} of 100`);
    expect([...page.querySelectorAll('del, ins')].map((line) => line.textContent)).toEqual(['Developer.', TAILORED.summary, 'Built the quote approval workflow in Apex.', TAILORED.bullets[0]!.text]);

    await press('Use my line');
    const kept = http.expectOne(`/api/nana/applications/${id}/resume`);
    const mine = kept.request.body as StoredResume;
    expect(mine.content.entries[0]!.groups[0]!.bullets[0]).toMatchObject({ text: 'Built the quote approval workflow in Apex.', changed: false });
    kept.flush({ saved: true });
    await settle();
    await giveDetail({ state: 'resume_ready', asks, resume: mine, read: true });
    expect(page.querySelectorAll('ins')).toHaveLength(1);

    await press('Approve this resume');
    await expectMove('resume_ready', 'ready_to_apply');
    await giveDetail({ state: 'ready_to_apply', asks, resume: mine, read: true });
    expect(text()).toContain('You approved this resume.');
  }, 30_000);

  it('stops when the person says so, and goes on only when they say so', async () => {
    saveResume();
    await start([{ ...job, asks, read: true }], known([yes]));
    await press('Stop');
    await giveDetail({ asks, read: true });
    expect(text()).toContain('You stopped Nana.');
    expect(ai!.asked).toEqual([]); // and no move either: `verify` would find it
    await press('Go on');
    await giveDetail({ asks, read: true });
    await expectMove('approved', 'tailoring');
    expect(ai!.asked).toHaveLength(1);
    http.expectOne(`/api/nana/applications/${id}/resume`).flush({ saved: true });
    await settle();
    await expectMove('tailoring', 'resume_ready');
  });

  it('stops at the limit of AI tokens with the job kept where it was, and goes on after a new limit', async () => {
    saveResume();
    localStorage.setItem('jobfinder.run', JSON.stringify({ limit: 10_000, spent: 9_990 }));
    const plain = ai!;
    ai = { get asked() { return plain.asked; }, local: false, contextTokens: plain.contextTokens, completeJson: (system: string, user: string, schema: never) => TestBed.inject(Spending).guard(plain).completeJson(system, user, schema) } as unknown as StandInAi;
    await start([{ ...job, asks, read: true }], known([yes]));
    await giveDetail({ asks, read: true });
    await expectMove('approved', 'tailoring');
    await expectMove('tailoring', 'approved'); // no resume was made, so none is saved
    expect(plain.asked).toEqual([]);
    expect(text()).toContain('Nana stopped at your limit of 10,000 AI tokens');
    expect(page.querySelector('.banner.error')).toBeNull();

    type('.limit input', '50000');
    await press('Go on');
    await giveDetail({ asks, read: true });
    await expectMove('approved', 'tailoring');
    expect(plain.asked).toHaveLength(1);
    http.expectOne(`/api/nana/applications/${id}/resume`).flush({ saved: true });
    await settle();
    await expectMove('tailoring', 'resume_ready');
  });
});
