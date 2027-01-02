import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { buildContent, untouchedDraft } from '../../../src/agents/draft';
import type { FactStore } from '../../../src/agents/facts';
import type { ApplicationDetail } from '../../../src/core/applications';
import type { StoredEmail, WrittenEmail } from '../../../src/core/profile-data';
import { Account } from './account';
import { AiSource } from './ai-source';
import { Jobs } from './jobs';

const ID = 'a'.repeat(32);
const FACTS: FactStore = {
  contact: { name: 'Asha Rao', location: 'Kolkata, India', phone: null, email: 'asha@example.com', links: [] }, headline: null, summary: 'Developer.', skillGroups: [], education: [], certifications: [], confirmed: [],
  entries: [{ id: 'j1', kind: 'job', title: 'Developer', organization: 'Acme', location: null, dates: null, start: null, groups: [{ id: 'j1g1', name: null, subtitle: null, bullets: [{ id: 'j1g1b1', text: 'Built the approval workflow in Apex.' }] }] }],
};
const JOB: ApplicationDetail = {
  id: ID, state: 'ready_to_apply', title: 'Developer', company: 'Globex', location: null, workMode: 'remote', source: 'lever', credit: { label: 'Lever', url: 'https://lever.test' },
  url: 'https://globex.test/jobs/1', applyUrl: 'https://globex.test/jobs/1', score: 80, matched: [], missing: [], experienceMin: null, postedAt: null, addedAt: 1, updatedAt: 1, read: true, emailChecked: false,
  description: 'We use Apex. Send your CV to jobs@globex.test.', asks: { keywords: [{ term: 'Apex', must: true }], note: null },
  resume: { content: buildContent(untouchedDraft(FACTS), FACTS), score: 97, before: 90, missing: [], rounds: 1, tailored: true, note: null, factsFrom: 1 }, form: null, email: null, history: [],
};
const GOOD = 'At Acme I built the approval workflow in Apex, which is what your posting asks for.';

describe('Email', { timeout: 60_000 }, () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<Jobs>;
  let page: HTMLElement;
  let email: StoredEmail | null;
  let hunter: { status: number; body: object };
  let asked: unknown[];

  const text = (): string => page.textContent!.replace(/\s+/g, ' ');
  const field = (selector: string): HTMLInputElement => page.querySelector<HTMLInputElement>(`app-email ${selector}`)!;
  async function settle(until: () => boolean): Promise<void> {
    for (const end = Date.now() + 20_000; !until() && Date.now() < end; ) {
      for (const call of http.match(() => true)) {
        const { method, url, body } = call.request;
        if (url.endsWith('/email')) call.flush({ saved: Boolean((email = body as StoredEmail)) });
        else if (url.endsWith('/contacts/find')) {
          asked.push(body);
          call.flush(hunter.body, { status: hunter.status, statusText: 'x' });
        } else if (method === 'GET') call.flush({ ...JOB, ...changes, email, emailChecked: email !== null });
        else call.flush({ saved: true });
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
      await fixture.whenStable();
    }
    expect(until(), text().slice(-1500)).toBe(true);
  }
  let changes: Partial<ApplicationDetail>;
  function press(label: string): void {
    const button = [...page.querySelectorAll<HTMLButtonElement>('app-email button')].find((item) => item.textContent?.trim().startsWith(label));
    expect(button, `the button "${label}"`).toBeDefined();
    button!.click();
  }
  function type(selector: string, value: string): void {
    field(selector).value = value;
    field(selector).dispatchEvent(new Event('input'));
  }
  async function start(job: Partial<ApplicationDetail> = {}, { emails = [] as WrittenEmail[], ai = null as object | null, gmail = false } = {}): Promise<void> {
    changes = job;
    email = job.email ?? null;
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), { provide: AiSource, useValue: { get: () => ai } }] });
    http = TestBed.inject(HttpTestingController);
    if (gmail) vi.spyOn(TestBed.inject(Account), 'googleClientId').mockReturnValue('client');
    fixture = TestBed.createComponent(Jobs);
    page = document.body.appendChild(fixture.nativeElement as HTMLElement);
    TestBed.tick();
    http.expectOne('/api/nana/applications').flush({ applications: [{ ...JOB, ...job }] });
    http.expectOne('/api/nana/about').flush({ profile: { facts: FACTS, source: 'a'.repeat(64), updatedAt: 1 }, answers: [], formAnswers: [], emails });
    await settle(() => text().includes('In progress 1'));
    [...page.querySelectorAll('button')].find((item) => item.textContent?.trim().startsWith('In progress'))!.click();
    await fixture.whenStable();
    page.querySelector<HTMLButtonElement>('.title')!.click();
    await settle(() => page.querySelector('app-email form') !== null);
  }

  beforeEach(() => {
    localStorage.clear();
    asked = [];
    hunter = { status: 200, body: { contact: null } };
  });
  afterEach(() => {
    page.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete (globalThis as { google?: unknown }).google;
  });

  it('writes to the address in the posting on its own, once the resume is approved', async () => {
    await start({}, { ai: { local: true, contextTokens: async () => 8192, completeJson: async () => ({ body: GOOD }) } });
    expect(email).toMatchObject({ to: 'jobs@globex.test', foundIn: 'posting', ownDomain: true, byAi: true, subject: 'Application for Developer: Asha Rao', note: null, handedOver: null });
    expect(field('textarea').value).toContain(`Hello,\n\nI'm applying for the Developer role at Globex. My resume for it is attached.\n\n${GOOD}`);
    expect(text()).toContain('From the posting: “Send your CV to jobs@globex.test”');
    expect(asked).toEqual([]); // Hunter is not asked when the posting has one
    expect(text()).not.toContain('globex.test belongs to'); // the company's own board gives this address
    expect(text()).not.toContain("globex.test has Globex's name");
  });

  it('warns about a look-alike domain, also in an email that was stored as safe', async () => {
    const stored: StoredEmail = { to: 'hr@globex-careers.test', name: null, foundIn: 'posting', evidence: 'Mail your CV', ownDomain: true, subject: 'Hi', body: 'Hello', byAi: false, note: null, writtenAt: 1, handedOver: null };
    await start({ source: 'pasted', email: stored, emailChecked: true });
    expect(page.querySelector('app-email .banner.error')!.textContent).toContain("Nana can't tell that globex-careers.test belongs to Globex.");
  });

  it('gives a file with the resume and the changes of the person in it', async () => {
    await start();
    expect(text()).toContain('made of lines from your resume');
    type('textarea', 'My own words.');
    let made: Blob | undefined;
    URL.createObjectURL = vi.fn((blob: Blob) => ((made = blob.type === 'message/rfc822' ? blob : made), 'blob:x'));
    URL.revokeObjectURL = vi.fn();
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    press('Download as an email file');
    await settle(() => text().includes('Open the file with your mail app'));
    expect(email).toMatchObject({ body: 'My own words.', to: 'jobs@globex.test', foundIn: 'posting', handedOver: { as: 'file' } });
    const file = await made!.text();
    expect(file).toMatch(/^X-Unsent: 1\r\nTo: jobs@globex\.test\r\n/);
    expect(file).toContain('Content-Type: application/pdf; name="Asha-Rao');
    expect(clicked).toHaveBeenCalled();
    expect(page.querySelector('app-email')!.textContent).not.toContain('Gmail'); // no Google client here
  });

  it('makes a Gmail draft from this page, and never sends', async () => {
    let options: { scope: string; callback: (reply: object) => void } | undefined;
    (globalThis as { google?: unknown }).google = {
      accounts: { oauth2: { initTokenClient: (given: typeof options) => ((options = given), { requestAccessToken: () => given!.callback({ access_token: 'pass', expires_in: 3600 }) }), hasGrantedAllScopes: () => true } },
    };
    const sent: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => (sent.push({ url, init }), new Response('{}')));
    await start({}, { gmail: true });
    press('Make a Gmail draft');
    await settle(() => text().includes('The draft is in your Gmail'));
    expect(options!.scope).toBe('https://www.googleapis.com/auth/gmail.compose');
    expect(sent.map(({ url }) => url)).toEqual(['https://gmail.googleapis.com/gmail/v1/users/me/drafts']);
    const { raw } = (JSON.parse(sent[0]!.init.body as string) as { message: { raw: string } }).message;
    expect(raw).toMatch(/^[\w-]+$/);
    expect(atob(raw.replace(/-/g, '+').replace(/_/g, '/'))).toMatch(/^To: jobs@globex\.test\r\n/);
    expect(email!.handedOver!.as).toBe('gmail');
  });

  it("asks Hunter.io with the person's key when the posting names nobody, and warns about another domain", async () => {
    await start({ description: 'We use Apex.' });
    expect(text()).toContain('The posting names no address for applications.');
    expect(email).toMatchObject({ to: '', body: '' });
    hunter.body = { contact: { email: 'priya@staffing.test', name: 'Priya Sen', evidence: 'Hunter.io, Recruiter', ownDomain: false } };
    type('input[type=password]', 'made-up-key');
    press('Save and look');
    await settle(() => email?.foundIn === 'hunter' && page.querySelector('app-email textarea') !== null);
    expect(asked).toEqual([{ company: 'Globex', key: 'made-up-key' }]);
    expect(field('textarea').value).toMatch(/^Hi Priya,/);
    expect(text()).toContain("Nana can't tell that staffing.test belongs to Globex.");
  });

  it('says when Hunter.io fails, and writes to an address the person types', async () => {
    localStorage.setItem('jobfinder.hunter', 'made-up-key');
    hunter = { status: 502, body: { error: 'Hunter.io refused the key.' } };
    await start({ description: 'We use Apex.' });
    expect(text()).toContain('Hunter.io refused the key.');
    type('input[type=email]', 'HR@globex.test');
    press('Write the email');
    await settle(() => Boolean(email?.body) && page.querySelector('app-email textarea') !== null);
    expect(email).toMatchObject({ to: 'hr@globex.test', foundIn: 'you', ownDomain: true });
    expect(text()).toContain("globex.test has Globex's name, but Nana can't check who owns it.");
  });

  it('does not write to one address twice in 30 days, unless the person asks', async () => {
    await start({}, { emails: [{ application: 'b'.repeat(32), to: 'jobs@globex.test', title: 'Tester', at: Date.now() - 86_400_000 }] });
    expect(email).toMatchObject({ to: 'jobs@globex.test', body: '' });
    expect(text()).toContain('about "Tester"');
    press('Write it anyway');
    await settle(() => Boolean(email?.body));
  });
});
