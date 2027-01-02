import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import type { Ai } from '../../../src/agents/ai';
import type { FactStore } from '../../../src/agents/facts';
import { tailorResume } from '../../../src/agents/tailor';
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

const CHANGED = { summary: 'Developer in Apex.', couldNot: 'I kept your job.' };

/** Answers a resume with READ, a second look with the same wrong line, a posting with one skill, and a job with one reworded line. */
class StandInAi implements Ai {
  readonly local = false;
  readonly asked: string[] = [];
  fail = '';
  contextTokens = (): Promise<null> => Promise.resolve(null);
  completeJson: Ai['completeJson'] = (_system, user, schema) => {
    this.asked.push(user);
    if (this.fail) return Promise.reject(new Error(this.fail));
    const answer = user.includes('VALUES:') ? { fixes: [] } : user.startsWith('RESUME:') ? READ : user.includes('REQUEST:') ? CHANGED : user.startsWith('JOB:') ? TAILORED : { keywords: [{ term: 'Kubernetes', must: true }] };
    return Promise.resolve(schema.parse(answer));
  };
}

describe('The resume and the questions', () => {
  let http: HttpTestingController;
  let ai: StandInAi | null;
  let page: HTMLElement;
  let fixture: ComponentFixture<unknown>;

  const text = (): string => page.textContent!.replace(/\s+/g, ' ');
  /** What the company's board says about a job. Asked before the AI is, so nearly every test here passes by it. */
  let listed: boolean | null;
  const settle = async (): Promise<void> => {
    for (let round = 0; round < 6; round++) {
      for (const question of http.match((request) => request.url.endsWith('/listed'))) question.flush({ listed });
      await new Promise((resolve) => setTimeout(resolve));
    }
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
    listed = true;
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
    expect(page.querySelector('#resume')).toBeNull(); // the card is gone, and what it saved is in the drawer
    expect(page.querySelector('dialog')!.textContent).toContain('Asha R. Rao. Jobs and projects: 1. Lines: 2.');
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
    const [yesButton, learningButton] = page.querySelectorAll<HTMLInputElement>('app-questions input[type=radio]');
    learningButton!.click();
    await settle();
    expect(page.querySelector('app-questions .wide input')).toBeNull(); // only a yes has a place where it was used
    yesButton!.click();
    await settle();
    type('app-questions .wide input', yes.detail);
    await settle();
    await press('Posting'); // a look at the posting does not lose what is typed
    expect(page.querySelector<HTMLElement>('app-questions')!.closest<HTMLElement>('.body')!.hidden).toBe(true);
    await press('This step');
    expect(page.querySelector<HTMLInputElement>('app-questions .wide input')!.value).toBe(yes.detail);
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
    await vi.waitFor(() => expect(page.querySelector('.foot a')?.getAttribute('href')).toBe('blob:pdf'), { timeout: 20_000 });
    expect(text()).toContain(`${resume.score} of 100`);
    expect([...page.querySelectorAll('del, ins')].map((line) => line.textContent)).toEqual(['Developer.', TAILORED.summary, 'Built the quote approval workflow in Apex.', TAILORED.bullets[0]!.text]);

    [...page.querySelectorAll<HTMLButtonElement>('.changes button')].at(-1)!.click(); // the first one is for the summary
    await settle();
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

  /** A job whose resume is there already. Each save is what the page reads next. */
  async function withResume(state: ApplicationDetail['state'], answers: object[]): Promise<{ save: () => Promise<StoredResume>; read: (resume?: StoredResume) => Promise<void> }> {
    URL.createObjectURL = () => 'blob:pdf';
    URL.revokeObjectURL = () => undefined;
    saveResume();
    const { content } = await tailorResume(ai!, facts as FactStore, [], job);
    ai!.asked.length = 0;
    let current: StoredResume = { content, score: 35, before: 30, missing: ['Kubernetes'], rounds: 1, tailored: true, note: null, factsFrom: 1 };
    const read = async (resume = current): Promise<void> => giveDetail({ state, asks, resume, read: true });
    await start([{ ...job, state, read: true }], known(answers));
    await press('In progress');
    page.querySelector<HTMLElement>('.jobs button')!.click();
    await settle();
    await read();
    return {
      read,
      save: async () => {
        const request = http.expectOne(`/api/nana/applications/${id}/resume`);
        current = request.request.body as StoredResume;
        request.flush({ saved: true });
        await settle();
        return current;
      },
    };
  }

  it('recreates a resume after an answer has changed, and the person chooses between the two', async () => {
    const { read, save } = await withResume('resume_ready', [{ key: 'kubernetes', skill: 'Kubernetes', has: false, detail: null }]);
    const choices = [...page.querySelectorAll<HTMLInputElement>('app-improve input[type=radio]')];
    expect(choices.map((item) => item.checked)).toEqual([false, false, true]); // the earlier no
    choices[0]!.click();
    await settle();
    await press('Recreate my resume');
    const answers = http.expectOne('/api/nana/answers');
    expect(answers.request.body.answers).toMatchObject([{ key: 'kubernetes', has: true }]);
    answers.flush({ saved: true });
    await settle();
    await read(); // before the AI is asked
    await read(); // and again before saving
    const both = await save();
    expect(both).toMatchObject({ score: 35, missing: ['Kubernetes'], proposed: { missing: [], request: null, before: expect.any(Number) }, older: [] });
    expect(both.proposed!.score).toBeGreaterThan(35);
    await read();
    expect(text()).toContain('Your new version is ready. Which one do you want?');
    expect(text()).toContain('Skill: Kubernetes');
    expect(text()).not.toContain('Approve this resume');

    await press('Use the new one');
    expect(await save()).toMatchObject({ score: both.proposed!.score, older: [{ score: 35 }] });
    await read();
    expect(text()).toContain('Earlier versions (1)');
    await press('Use this one');
    expect(await save()).toMatchObject({ score: 35, older: [{ score: both.proposed!.score }] });
    await read();
  });

  it('changes an approved resume on request, asks about a skill first, and leaves the job where it is', async () => {
    const { read, save } = await withResume('ready_to_apply', []);
    type('app-improve textarea', 'Shorter, and add Docker');
    await settle();
    await press('Make this version');
    expect(ai!.asked).toEqual([]);
    expect(text()).toContain("Your request names a skill that your resume doesn't show.");
    const [, learning] = page.querySelectorAll<HTMLInputElement>('app-improve input[name^=request]');
    learning!.click();
    await settle();
    await press('Make this version');
    http.expectOne('/api/nana/answers').flush({ saved: true });
    await settle();
    await read();
    await read();
    const both = await save();
    expect(ai!.asked).toHaveLength(1);
    expect(both.proposed).toMatchObject({ request: 'Shorter, and add Docker', also: ['Docker'], note: 'I kept your job.', content: { summary: 'Developer in Apex.', learning: ['Docker'] } });
    expect(both.content.summary).not.toBe('Developer in Apex.'); // the approved one stays in use
    await read();
    await press('Keep the old one');
    expect(await save()).toMatchObject({ content: { summary: both.content.summary }, older: [{ request: 'Shorter, and add Docker' }] });
    await read();
    expect(text()).toContain('You approved this resume.');
  });

  it('says that a skill being learned holds the score back, and leaves out one the job does not name', async () => {
    const { read } = await withResume('resume_ready', []);
    const { content } = await tailorResume(ai!, facts as FactStore, [], job);
    await press('Close');
    page.querySelector<HTMLElement>('.jobs button')!.click();
    await settle();
    await read({ content: { ...content, learning: ['Kubernetes', 'Docker'] }, score: 70, before: 30, missing: [], rounds: 1, tailored: true, note: null, factsFrom: 1, also: ['Docker'] });
    expect(page.querySelector('#tailored-title')!.textContent).toBe('Not above 95, because you are still learning Kubernetes');
  });

  it('leaves the resume as it was when the new version fails or the form is being filled by then', async () => {
    const { read } = await withResume('ready_to_apply', []);
    ai!.fail = 'The provider is busy.';
    type('app-improve textarea', 'Shorter');
    await settle();
    await press('Make this version');
    await read();
    expect(page.querySelector('app-improve .banner.error')!.textContent).toContain('The provider is busy.');
    ai!.fail = '';
    await press('Make this version');
    await read();
    await giveDetail({ state: 'filling', asks, read: true });
    expect(page.querySelector('app-improve .banner.error')!.textContent).toContain('cannot change any more');
  });

  it('says why an approved job waits, and goes on by itself once the resume is saved', async () => {
    saveResume();
    await start([{ ...job, state: 'review' }]);
    await press('Developer'); // open it, then approve it: the panel stays, and says what comes next
    await giveDetail({ state: 'review' });
    await press('Approve');
    await expectMove('review', 'approved');
    await giveDetail({});
    expect(page.querySelector('.next')!.textContent).toContain("Nana hasn't read your resume yet");
    expect(text()).toContain('Go to my resume');
    expect(page.querySelector('.banner.ok')!.textContent).toContain("Nana hasn't read your resume yet");
    await press('In progress');
    expect(page.querySelector('.jobs .chip')!.textContent).toBe('Waiting for your resume');

    await press('Read my resume');
    await press('Save to my account');
    http.expectOne('/api/nana/profile').flush({ saved: true });
    await settle();
    expect(page.querySelector('.jobs .chip')!.textContent).toBe('Nana is working on it');
    await giveDetail({});
    http.expectOne(`/api/nana/applications/${id}/keywords`).flush({ saved: true });
    await settle();
    await giveDetail({ asks, read: true });
    await expectMove('approved', 'questions');
    expect(page.querySelector('.banner.ask')!.textContent).toContain('Nana has questions for you about Developer at Globex.');
    await press('Answer them');
    await giveDetail({ state: 'questions', asks, read: true });
    expect(text()).toContain('Nana has a question for you');
    expect(page.querySelector('.banner.ask')).toBeNull(); // they are looking at it
  });

  it('waits for an AI, and goes on when there is one after coming back from Find jobs', async () => {
    saveResume();
    const later = ai;
    ai = null;
    await start([{ ...job, asks, read: true }], known([yes]));
    await press('In progress');
    expect(page.querySelector('.jobs .chip')!.textContent).toBe('Waiting for an AI');
    ai = later;
    window.dispatchEvent(new Event('focus'));
    await settle();
    await giveDetail({ asks, read: true });
    await expectMove('approved', 'tailoring');
    http.expectOne(`/api/nana/applications/${id}/resume`).flush({ saved: true });
    await settle();
    await expectMove('tailoring', 'resume_ready');
  });

  it('keeps the reason of a failure with the job, and tries again when asked', async () => {
    saveResume();
    ai!.fail = 'The provider is busy.';
    await start([{ ...job, asks, read: true }], known([yes]));
    await giveDetail({ asks, read: true });
    await expectMove('approved', 'tailoring');
    await expectMove('tailoring', 'approved');
    await press('In progress');
    await press('Developer');
    await giveDetail({ asks, read: true });
    expect(page.querySelector('.next')!.textContent).toContain('Nana could not finish this step. The provider is busy.');
    ai!.fail = '';
    await press('Try again');
    await giveDetail({ asks, read: true });
    await expectMove('approved', 'tailoring');
    await giveDetail({ state: 'tailoring', asks, read: true, history: [{ at: 1, from: null, to: 'review' }] });
    expect(text()).toContain('Nana had no questions for this job.');
    http.expectOne(`/api/nana/applications/${id}/resume`).flush({ saved: true });
    await settle();
    await expectMove('tailoring', 'resume_ready');
    await giveDetail({ state: 'resume_ready', asks, read: true });
  });

  it('uses no AI for a job that the company took off its board, unless the person wants to go on', async () => {
    saveResume();
    listed = false;
    await start([{ ...job, asks, read: true }], known([yes]));
    await giveDetail({ asks, read: true });
    expect(ai!.asked).toEqual([]); // and no move either: `verify` would find it
    await press('In progress');
    expect(page.querySelector('.jobs .chip')!.textContent).toBe('May be closed');
    await press('Developer');
    await giveDetail({ asks, read: true });
    expect(page.querySelector('.next')!.textContent).toContain("This job is not on Globex's job board any more");
    await press('Go on anyway');
    await giveDetail({ asks, read: true });
    await expectMove('approved', 'tailoring');
    await giveDetail({ state: 'tailoring', asks, read: true });
    http.expectOne(`/api/nana/applications/${id}/resume`).flush({ saved: true });
    await settle();
    await expectMove('tailoring', 'resume_ready');
    await giveDetail({ state: 'resume_ready', asks, read: true });
  });

  it('saves nothing when the AI fails to read a job, and reads it again when asked', async () => {
    saveResume();
    ai!.fail = 'The provider is busy.';
    await start([job], known([]));
    await giveDetail({});
    http.expectNone(`/api/nana/applications/${id}/keywords`); // a shorter list would have stayed for ever
    await press('In progress');
    expect(page.querySelector('.jobs .chip')!.textContent).toBe("Couldn't read it");
    await press('Developer');
    await giveDetail({});
    expect(page.querySelector('.next')!.textContent).toContain('Nana could not read what this job asks for. The provider is busy.');
    ai!.fail = '';
    await press('Read again');
    await giveDetail({});
    const saved = http.expectOne(`/api/nana/applications/${id}/keywords`);
    expect(saved.request.body).toEqual(asks);
    saved.flush({ saved: true });
    await settle();
    await giveDetail({ asks, read: true });
    await expectMove('approved', 'questions');
    await giveDetail({ state: 'questions', asks, read: true });
  });

  it('goes on without the AI only when the person says so', async () => {
    saveResume();
    ai!.fail = 'The model gave no valid answer.';
    await start([job], known([]));
    await giveDetail({});
    await press('In progress');
    await press('Developer');
    await giveDetail({});
    await press('Go on without it');
    await giveDetail({});
    const saved = http.expectOne(`/api/nana/applications/${id}/keywords`);
    expect(saved.request.body).toEqual({ keywords: asks.keywords, note: expect.stringContaining("only skills on Nana's own list") });
    expect(ai!.asked).toHaveLength(1);
    saved.flush({ saved: true });
    await settle();
    await giveDetail({ asks, read: true });
    await expectMove('approved', 'questions');
    await giveDetail({ state: 'questions', asks, read: true });
  });

  it('can read a job again that was saved after an AI failure', async () => {
    saveResume();
    const short = { keywords: [], note: "Your AI could not read this job, so only skills on Nana's own list were found." };
    await start([{ ...job, state: 'questions', asks: short, read: true }], known([]));
    await press('In progress');
    await press('Developer');
    await giveDetail({ state: 'questions', asks: short, read: true });
    expect(text()).toContain('Some skills may be missing');
    ai!.fail = 'The provider is busy.';
    await press('Read again');
    await giveDetail({ state: 'questions', asks: short, read: true });
    expect(text()).toContain('Developer at Globex: The provider is busy.'); // and what was saved is still there
    ai!.fail = '';
    await press('Read again');
    await giveDetail({ state: 'questions', asks: short, read: true });
    const saved = http.expectOne(`/api/nana/applications/${id}/keywords`);
    expect(saved.request.body).toEqual(asks);
    saved.flush({ saved: true });
    await settle();
    await giveDetail({ state: 'questions', asks, read: true });
    expect(text()).toContain('Have you used Kubernetes?');
    expect(text()).not.toContain('Some skills may be missing');
  });

  it('says that another tab is at work, and goes on after it', async () => {
    saveResume();
    let release = (): void => undefined;
    const locks = {
      request: async (_name: string, ...rest: unknown[]) => {
        const work = rest.at(-1) as (lock: object | null) => Promise<unknown>;
        if (rest.length > 1) return work(null); // "if available": it is not
        await new Promise<void>((resolve) => (release = resolve));
        return work({});
      },
    };
    const used = vi.spyOn(navigator, 'locks', 'get').mockReturnValue(locks as unknown as LockManager);
    await start([{ ...job, asks, read: true }], known([yes]));
    used.mockRestore();
    await press('In progress');
    expect(page.querySelector('.jobs .chip')!.textContent).toBe('Waiting for another tab');
    release();
    await settle();
    http.expectOne('/api/nana/applications').flush({ applications: [{ ...job, state: 'resume_ready' }] }); // the other tab did it
    http.expectOne('/api/nana/about').flush(known([yes]));
    await settle();
    expect(page.querySelector('.jobs .chip')!.textContent).toBe('Resume ready to check');
    expect(ai!.asked).toEqual([]);
  });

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
