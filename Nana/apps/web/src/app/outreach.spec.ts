import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Outreach } from './outreach';
import { type OutreachEmail, gmailComposeUrl } from './outreach-api';

function email(overrides: Partial<OutreachEmail> = {}): OutreachEmail {
  return {
    id: 'e1', toEmail: 'jobs@acme.com', subject: 'Application: Developer', body: 'Hello & thanks',
    domainVerified: true, status: 'draft', model: 'stub', createdAt: '2026-11-09T10:00:00Z', sentAt: null,
    jobs: [{ jobId: 'j1', title: 'Developer', companyName: 'Acme', url: 'https://acme.example/1' }],
    evidence: 'Send your CV to jobs@acme.com', ...overrides,
  };
}

describe('Outreach', () => {
  let http: HttpTestingController;

  async function start(drafts: OutreachEmail[]) {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(Outreach);
    fixture.detectChanges();
    http.expectOne('/api/outreach').flush({ dailyLimit: 10, sentToday: 3, drafts, recent: [] });
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }

  afterEach(() => http.verify());

  it('shows a verified draft with its evidence, compose links and the daily count', async () => {
    const el = await start([email()]);
    expect(el.textContent).toContain('Sent today: 3 of 10');
    expect(el.textContent).toContain('From the posting: "Send your CV to jobs@acme.com"');
    const gmail = Array.from(el.querySelectorAll('a')).find((a) => a.textContent?.includes('Open in Gmail'));
    expect(gmail?.getAttribute('href')).toBe(gmailComposeUrl(email()));
    expect(gmail?.getAttribute('href')).toContain('body=Hello%20%26%20thanks');

    el.querySelector<HTMLButtonElement>('button.sent')?.click();
    http.expectOne('/api/outreach/e1/sent').flush({ status: 'sent' });
    http.expectOne('/api/outreach').flush({ dailyLimit: 10, sentToday: 4, drafts: [], recent: [] });
  });

  it('keeps an unverified address locked until you tick it', async () => {
    const el = await start([email({ domainVerified: false, toEmail: 'acme.hr@gmail.com' })]);
    expect(el.textContent).toContain('Unverified domain');
    expect(el.querySelector<HTMLButtonElement>('button.sent')?.disabled).toBe(true);
    expect(Array.from(el.querySelectorAll('a')).some((a) => a.textContent?.includes('Open in Gmail'))).toBe(false);
  });
});
