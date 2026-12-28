import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { App } from './app';

const ASHA = { email: 'asha@example.com', name: 'Asha Rao' };

describe('App', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<App>;

  const page = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const text = (): string => page().textContent ?? '';
  const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  };
  async function press(label: string): Promise<void> {
    const button = [...page().querySelectorAll('button')].find((item) => item.textContent?.trim() === label);
    expect(button, `the button "${label}"`).toBeDefined();
    button!.click();
    await settle();
  }

  /** Opens the page. `me` is the signed-in person, or null when nobody is. */
  async function open(config: object = {}, me: typeof ASHA | null = null): Promise<void> {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(App);
    const all = { open: true, googleClientId: null, testSignIn: true, ...config };
    http.expectOne('/api/nana/config').flush(all);
    await settle();
    if (!all.open) return;
    const request = http.expectOne('/api/nana/me');
    if (me) {
      request.flush(me);
      await settle();
      http.expectOne('/api/nana/applications').flush({ applications: [] });
    http.expectOne('/api/nana/about').flush({ profile: null, answers: [], formAnswers: [], emails: [] });
    } else request.flush({ error: 'Please sign in.' }, { status: 401, statusText: 'Unauthorized' });
    await settle();
  }

  beforeEach(() => {
    localStorage.clear();
    HTMLDialogElement.prototype.showModal = function () { this.open = true; }; // the test browser has none
  });
  afterEach(() => http.verify());

  it('says that Nana is not open yet, and points to Find jobs', async () => {
    await open({ open: false });
    expect(text()).toContain('Nana is not open yet');
    expect(page().querySelector('main a')?.getAttribute('href')).toBe('/');
  });

  it('leads to the other pages and to the AI settings, and says whether an AI is set up', async () => {
    await open({ open: false });
    const links = [...page().querySelectorAll('header a')];
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['/', '/', '/nana/', '/guide', '/?ai']);
    expect(links.at(-1)?.textContent).toContain('off');
  });

  it('asks a new visitor to sign in, then shows who is signed in', async () => {
    await open();
    expect(text()).toContain('Sign in to use Nana');
    await press('Sign in as a tester');
    const request = http.expectOne('/api/nana/session');
    expect(request.request.body).toEqual({ testName: 'Tester' });
    request.flush(ASHA);
    await settle();
    http.expectOne('/api/nana/applications').flush({ applications: [] });
    http.expectOne('/api/nana/about').flush({ profile: null, answers: [], formAnswers: [], emails: [] });
    await settle();
    expect(text()).toContain('Asha Rao');
    expect(text()).not.toContain('Sign in to use Nana');
  });

  it('shows the test sign-in only when the server allows it', async () => {
    await open({ testSignIn: false });
    expect(page().querySelector('form')).toBeNull();
  });

  it("shows the server's own words when a sign-in is refused", async () => {
    await open();
    await press('Sign in as a tester');
    http.expectOne('/api/nana/session').flush({ error: 'This sign-in is too old. Please sign in again.' }, { status: 401, statusText: 'Unauthorized' });
    await settle();
    expect(page().querySelector('[role=alert]')?.textContent).toContain('too old');
    expect(text()).toContain('Sign in to use Nana');
  });

  it('signs out', async () => {
    await open({}, ASHA);
    await press('Asha Rao');
    expect(page().querySelector('dialog')?.open).toBe(true);
    await press('Sign out');
    const request = http.expectOne('/api/nana/session');
    expect(request.request.method).toBe('DELETE');
    request.flush({ signedOut: true });
    await settle();
    expect(text()).toContain('Sign in to use Nana');
    expect(text()).not.toContain('asha@example.com');
  });

  it('deletes the account only after a second, clearly worded press', async () => {
    await open({}, ASHA);
    await press('Asha Rao');
    expect(page().querySelector('a[download]')?.getAttribute('href')).toBe('/api/nana/me/data');
    await press('Delete my account');
    http.expectNone('/api/nana/me');
    expect(text()).toContain('cannot be undone');
    await press('Keep my account');
    await press('Delete my account');
    await press('Delete my account and data');
    const request = http.expectOne('/api/nana/me');
    expect(request.request.method).toBe('DELETE');
    request.flush({ deleted: true });
    await settle();
    expect(text()).toContain('Sign in to use Nana');
  });

  it('keeps the person signed in and says why when deleting fails', async () => {
    await open({}, ASHA);
    await press('Asha Rao');
    await press('Delete my account');
    await press('Delete my account and data');
    http.expectOne('/api/nana/me').error(new ProgressEvent('error'), { status: 0 });
    await settle();
    expect(page().querySelector('[role=alert]')?.textContent).toContain('could not be reached');
    expect(text()).toContain('asha@example.com');
  });
});
