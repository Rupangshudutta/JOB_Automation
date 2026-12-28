import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import type { FormField } from '../../../src/agents/form';
import { buildContent, untouchedDraft } from '../../../src/agents/draft';
import type { FactStore } from '../../../src/agents/facts';
import type { ApplicationDetail, ApplicationState } from '../../../src/core/applications';
import type { StoredForm } from '../../../src/core/profile-data';
import { FROM_EXTENSION, TO_EXTENSION, type Answer, type Request } from '../../../src/extension/messages';
import { AiSource } from './ai-source';
import { Jobs } from './jobs';

const ID = 'a'.repeat(32);
const FACTS: FactStore = {
  contact: { name: 'Asha Rao', location: 'Kolkata, India', phone: null, email: 'asha@example.com', links: [] }, headline: null, summary: 'Developer.', skillGroups: [], education: [], certifications: [], confirmed: [],
  entries: [{ id: 'j1', kind: 'job', title: 'Developer', organization: 'Acme', location: null, dates: null, start: null, groups: [{ id: 'j1g1', name: null, subtitle: null, bullets: [{ id: 'j1g1b1', text: 'Built the approval workflow in Apex.' }] }] }],
};
const RESUME = { content: buildContent(untouchedDraft(FACTS), FACTS), score: 97, before: 90, missing: [], rounds: 1, tailored: true, note: null, factsFrom: 1 };
const JOB: ApplicationDetail = {
  id: ID, state: 'ready_to_apply', title: 'Developer', company: 'Globex', location: null, workMode: 'remote', source: 'lever', credit: { label: 'Lever', url: 'https://lever.test' },
  url: 'https://jobs.lever.co/globex/1', applyUrl: 'https://jobs.lever.co/globex/1', score: 80, matched: [], missing: [], experienceMin: null, postedAt: null, addedAt: 1, updatedAt: 1, read: true, emailChecked: true,
  description: 'We use Apex.', asks: { keywords: [], note: null }, resume: RESUME, form: null, email: null, history: [],
};
const field = (index: number, label: string, more: Partial<FormField> = {}): FormField => ({ index, label, kind: 'text', required: true, options: [], ...more });
const EMAIL = field(0, 'Email');
const CV = field(1, 'Resume/CV', { kind: 'file' });
const PAY = field(2, 'Expected salary');
const AGREE = field(3, 'I agree to the terms', { kind: 'checkbox' });

describe('Applying', { timeout: 60_000 }, () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<Jobs>;
  let page: HTMLElement;
  let state: ApplicationState;
  let form: StoredForm | null;
  let sent: Request[];
  let installed: boolean;
  let version: string;
  let hear: (event: MessageEvent) => void;

  const text = (): string => page.textContent!.replace(/\s+/g, ' ');
  /** Answers the server's side of everything that is not looked at by a test, until what the test waits for is there. The PDF library can take seconds on a busy computer. */
  async function settle(until: () => boolean): Promise<void> {
    for (const end = Date.now() + 20_000; !until() && Date.now() < end; ) {
      for (const call of http.match(() => true)) {
        const { method, url, body } = call.request;
        if (url.endsWith('/state')) call.flush({ state: (state = (body as { to: ApplicationState }).to) });
        else if (url.endsWith('/form')) call.flush({ saved: Boolean((form = body as StoredForm)) });
        else if (method === 'GET') call.flush({ ...JOB, state, form });
        else call.flush({ saved: true });
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
      await fixture.whenStable();
    }
  }
  const last = <T extends Request['type']>(type: T): Extract<Request, { type: T }> => [...sent].reverse().find((item) => item.type === type) as Extract<Request, { type: T }>;
  const say = async (answer: Answer): Promise<void> => {
    window.dispatchEvent(new MessageEvent('message', { data: { channel: FROM_EXTENSION, answer }, origin: location.origin, source: window }));
  };
  async function press(label: string): Promise<void> {
    const button = [...page.querySelectorAll('button')].find((item) => item.textContent?.trim().startsWith(label));
    expect(button, `the button "${label}"`).toBeDefined();
    button!.click();
  }
  function type(label: string, value: string): void {
    const input = page.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
    input.value = value;
    input.dispatchEvent(new Event(input.tagName === 'SELECT' ? 'change' : 'input'));
  }
  async function start(job: Partial<ApplicationDetail> = {}, formAnswers: object[] = []): Promise<void> {
    state = job.state ?? JOB.state;
    form = job.form ?? null;
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), { provide: AiSource, useValue: { get: () => null } }] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(Jobs);
    page = document.body.appendChild(fixture.nativeElement as HTMLElement);
    TestBed.tick();
    http.expectOne('/api/nana/applications').flush({ applications: [{ ...JOB, ...job }] });
    http.expectOne('/api/nana/about').flush({ profile: { facts: FACTS, source: 'a'.repeat(64), updatedAt: 1 }, answers: [], formAnswers, emails: [] });
    await settle(() => page.querySelectorAll('.tabs button').length > 0 && text().includes('In progress 1'));
    await press('In progress');
    await fixture.whenStable();
    page.querySelector<HTMLButtonElement>('.title')!.click();
    await settle(() => page.querySelector('app-apply') !== null);
    await settle(() => sent.length > 0 && (!installed || job.state !== undefined || !text().includes('Nana opens') || text().includes('Fill the form')));
    if (installed && !job.state && job.url === undefined) await settle(() => text().includes('Fill the form'));
  }

  beforeEach(() => {
    sent = [];
    installed = true;
    version = '1.1.0';
    hear = (event) => {
      if (event.data?.channel !== TO_EXTENSION) return;
      const request = event.data.request as Request;
      sent.push(request);
      if (request.type === 'hello' && installed) void say({ type: 'hello', version });
    };
    window.addEventListener('message', hear);
  });
  afterEach(() => {
    window.removeEventListener('message', hear);
    page.remove();
  });

  it('fills what it knows, asks the rest, fills that too, and hands the form over', async () => {
    await start();
    await press('Fill the form');
    await settle(() => Boolean(last('open')));
    expect(last('open')).toEqual({ type: 'open', job: ID, url: 'https://jobs.lever.co/globex/1/apply', about: 'Developer at Globex' });
    expect(state).toBe('filling');

    void say({ type: 'fields', job: ID, fields: [EMAIL, CV, PAY, AGREE] });
    await settle(() => Boolean(last('fill')));
    expect(last('fill').values).toEqual([{ index: 0, value: 'asha@example.com' }, { index: 1, value: 'resume' }]);
    expect(atob(last('fill').resume!.base64).slice(0, 5)).toBe('%PDF-');

    void say({ type: 'filled', job: ID, results: [{ label: 'Email', ok: true, detail: '' }, { label: 'Resume/CV', ok: true, detail: '' }], fields: [EMAIL, CV, PAY, AGREE] });
    await settle(() => state === 'needs_answers' && Boolean(page.querySelector('[aria-label="Expected salary"]')));
    expect(last('say').text).toBe('filled 2 fields and has 1 question for you.');
    const use = [...page.querySelectorAll('button')].find((item) => item.textContent?.includes('Use these answers'))!;
    expect(use.disabled).toBe(true);
    type('Expected salary', '14 LPA');
    await fixture.whenStable();
    sent = [];
    await press('Use these answers');
    await settle(() => Boolean(last('fill')));
    expect(last('fill')).toMatchObject({ values: [{ index: 2, value: '14 LPA' }], resume: null });

    // The answer brought up a new question that is not required.
    void say({ type: 'filled', job: ID, results: [{ label: 'Expected salary', ok: false, detail: 'The page changed what was typed.' }], fields: [EMAIL, CV, PAY, AGREE, field(4, 'Currency', { required: false })] });
    await settle(() => text().includes('press Submit there'));
    expect(last('say').text).toContain('Left for you: "Expected salary", "I agree to the terms".');
    expect(text()).toContain('press Submit there');
    expect(text()).toContain('Expected salary The page changed what was typed.');
    expect(form!.fields.map((item) => [item.label, item.action, item.ok])).toEqual([
      ['Email', 'fill', true], ['Resume/CV', 'fill', true], ['Expected salary', 'fill', false], ['I agree to the terms', 'leave', null], ['Currency', 'blank', null],
    ]);
  });

  it('opens the form again with the answers when its tab was closed, also after a reload', async () => {
    const asks = { ...PAY, action: 'ask' as const, value: null, suggestion: '12 LPA', reason: 'Is it still right?', confirmed: false, ok: null, detail: '' };
    await start({ state: 'needs_answers', form: { url: 'x', fields: [asks] } });
    expect(page.querySelector<HTMLInputElement>('[aria-label="Expected salary"]')!.value).toBe('12 LPA');
    const [remember] = [...page.querySelectorAll<HTMLInputElement>('fieldset input[type=checkbox]')];
    expect(remember!.checked).toBe(false); // personal answers are kept only when the person says so
    await press('Use these answers');
    await settle(() => Boolean(last('open')));
    void say({ type: 'fields', job: ID, fields: [PAY] });
    await settle(() => Boolean(last('fill')));
    expect(last('fill').values).toEqual([{ index: 2, value: '12 LPA' }]);
  });

  it('keeps an answer for other forms only when the person wants that', async () => {
    const why = { ...field(0, 'Why Globex?', { kind: 'textarea' }), action: 'ask' as const, value: null, suggestion: null, reason: 'A new question.', confirmed: false, ok: null, detail: '' };
    await start({ state: 'needs_answers', form: { url: 'x', fields: [why] } });
    type('Why Globex?', 'Your approvals work.');
    await fixture.whenStable();
    await press('Use these answers');
    await new Promise((resolve) => setTimeout(resolve));
    const kept = http.expectOne('/api/nana/form-answers');
    expect(kept.request.body).toEqual({ answers: [{ key: 'whyglobex', company: 'globex', question: 'Why Globex?', answer: 'Your approvals work.' }] });
    kept.flush({ saved: true });
    await settle(() => Boolean(last('open')));
  });

  it('says what went wrong and puts the job back', async () => {
    await start();
    await press('Fill the form');
    await settle(() => Boolean(last('open')));
    void say({ type: 'problem', job: ID, reason: 'There is no application form on that page.' });
    await settle(() => state === 'ready_to_apply' && text().includes('There is no application form'));
    expect(text()).toContain('There is no application form on that page.');
  });

  it('without the extension it says how to get it, and gives the details to copy', async () => {
    installed = false;
    await start();
    await settle(() => text().includes('Load unpacked'));
    expect(page.querySelector('a[download][href="/nana-extension.zip"]')).not.toBeNull();
    expect(text()).toContain('asha@example.com Copy');
  });

  /** A job whose form Nana has no address for. */
  async function startElsewhere(applyUrl: string, more: Partial<ApplicationDetail> = {}): Promise<void> {
    const { url, applyUrl: form } = JOB;
    Object.assign(JOB, { url: applyUrl, applyUrl });
    try {
      await start({ url: applyUrl, applyUrl, ...more });
    } finally {
      Object.assign(JOB, { url, applyUrl: form });
    }
  }
  const POSTING = 'https://himalayas.app/companies/globex/jobs/developer';

  it('leads the person to another kind of form, and fills it page by page when they press the button there', async () => {
    await startElsewhere(POSTING);
    await settle(() => text().includes('so you lead the way'));
    expect(last('current')).toEqual({ type: 'current', job: ID, about: 'Developer at Globex' });
    await press('Open the posting');
    await settle(() => Boolean(last('open')));
    expect(last('open')).toMatchObject({ url: POSTING });
    expect(state).toBe('ready_to_apply'); // nothing is being filled yet

    // The button was pressed on the first page. The site knows the phone number already.
    void say({ type: 'fields', job: ID, fields: [EMAIL, field(1, 'Phone', { has: true })] });
    await settle(() => Boolean(last('fill')));
    expect(state).toBe('filling');
    expect(last('fill').values).toEqual([{ index: 0, value: 'asha@example.com' }]);
    void say({ type: 'filled', job: ID, results: [{ label: 'Email', ok: true, detail: '' }], fields: [{ ...EMAIL, has: true }, field(1, 'Phone', { has: true })] });
    await settle(() => state === 'ready_to_submit');
    expect(last('say').text).toContain('If there is a next page, go there and press the button again.');

    // And on the second one.
    sent = [];
    void say({ type: 'fields', job: ID, fields: [field(0, 'Resume/CV', { kind: 'file' })] });
    await settle(() => Boolean(last('fill')));
    expect(last('fill').values).toEqual([{ index: 0, value: 'resume' }]);
    void say({ type: 'filled', job: ID, results: [{ label: 'Resume/CV', ok: true, detail: '' }], fields: [field(0, 'Resume/CV', { kind: 'file', has: true })] });
    await settle(() => state === 'ready_to_submit' && form?.fields.length === 2);
    expect(form!.fields.map((item) => [item.label, item.ok])).toEqual([['Email', true], ['Resume/CV', true]]);
  });

  it('keeps the answers when the form went to another page meanwhile', async () => {
    const asks = { ...PAY, action: 'ask' as const, value: null, suggestion: '12 LPA', reason: 'Is it still right?', confirmed: false, ok: null, detail: '' };
    await startElsewhere(POSTING, { state: 'needs_answers', form: { url: POSTING, fields: [asks] } });
    await press('Use these answers');
    await settle(() => text().includes('Your answers are kept'));
    expect(last('open')).toBeUndefined(); // the person is on the form already
    expect(form!.fields).toMatchObject([{ label: 'Expected salary', value: '12 LPA', confirmed: true, ok: null }]);
    void say({ type: 'fields', job: ID, fields: [PAY] });
    await settle(() => Boolean(last('fill')));
    expect(last('fill').values).toEqual([{ index: 2, value: '12 LPA' }]);
  });

  it('asks for the new extension when an old one is there', async () => {
    version = '1.0.0';
    await startElsewhere(POSTING);
    await settle(() => text().includes("Nana's extension has a new version"));
    expect(text()).not.toContain('Open the posting It');
  });

  it('stays off sites that forbid tools', async () => {
    await startElsewhere('https://www.linkedin.com/jobs/view/1');
    await settle(() => text().includes("LinkedIn doesn't allow tools on its pages"));
    expect([...page.querySelectorAll('app-apply button')].some((button) => /Open the posting|Fill the form/.test(button.textContent!))).toBe(false);
    expect(page.querySelector('app-apply details[open]')).not.toBeNull();
  });
});
