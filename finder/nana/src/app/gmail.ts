import { Injectable, inject } from '@angular/core';
import { textToBase64 } from '../../../src/web/base64';
import { emailFile, type Mail } from '../../../src/web/email-file';
import { Account } from './account';
import { loadGoogle } from './google';

/** The smallest permission with which Google lets a site make a draft. It would also allow sending, which Nana never does. */
const SCOPE = 'https://www.googleapis.com/auth/gmail.compose';
const DRAFTS = 'https://gmail.googleapis.com/gmail/v1/users/me/drafts';

/**
 * Puts drafts into the person's own Gmail, straight from this page. Our server never sees the mail or the
 * permission. The permission lives in this page's memory for an hour at most and is gone when the page closes.
 */
@Injectable({ providedIn: 'root' })
export class Gmail {
  private readonly account = inject(Account);
  private token: { value: string; until: number } | null = null;

  /** Not on a tester's own computer without a Google client. */
  available(): boolean {
    return this.account.googleClientId() !== null;
  }

  /** Loaded before it is needed: browsers open Google's window only right after a click. */
  prepare(): void {
    if (this.available()) void loadGoogle().catch(() => undefined);
  }

  /** Call this first in a click. */
  async allow(): Promise<string> {
    if (this.token && this.token.until > Date.now()) return this.token.value;
    const clientId = this.account.googleClientId();
    if (!clientId) throw new Error('Gmail is not set up here. Use the email file instead.');
    const google = await loadGoogle();
    const reply = await new Promise<{ access_token?: string; expires_in?: number }>((resolve, reject) => {
      google.oauth2
        .initTokenClient({
          client_id: clientId,
          scope: SCOPE,
          login_hint: this.account.me()?.email,
          prompt: '', // asks for permission only the first time
          callback: (answer) =>
            answer.access_token && google.oauth2.hasGrantedAllScopes(answer, SCOPE)
              ? resolve(answer)
              : reject(new Error('Google did not give Nana permission to make a draft. Allow it, or use the email file instead.')),
          error_callback: ({ type }) =>
            reject(new Error(type === 'popup_failed_to_open' ? "Your browser blocked Google's window. Allow pop-ups for this page and try again." : "Google's window was closed, so no draft was made.")),
        })
        .requestAccessToken();
    });
    // A minute less, so that it never ends on the way.
    this.token = { value: reply.access_token!, until: Date.now() + ((reply.expires_in ?? 0) - 60) * 1000 };
    return this.token.value;
  }

  async makeDraft(token: string, mail: Mail): Promise<void> {
    const raw = textToBase64(emailFile(mail)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    let response: Response;
    try {
      response = await fetch(DRAFTS, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ message: { raw } }) });
    } catch {
      throw new Error('Gmail could not be reached. Please try again, or use the email file.');
    }
    if (response.ok) return;
    if (response.status === 401) this.token = null;
    const text = await response.text();
    if (response.status === 403 && /accessNotConfigured|SERVICE_DISABLED/.test(text)) throw new Error('Gmail is not switched on for this site yet. Use the email file instead.');
    throw new Error(response.status === 401 ? 'The permission from Google has ended. Please try again.' : `Gmail did not take the draft (error ${response.status}). Use the email file instead.`);
  }

  /** The person's drafts, in the account that Nana knows. */
  draftsUrl(): string {
    return `https://mail.google.com/mail/?authuser=${encodeURIComponent(this.account.me()?.email ?? '')}#drafts`;
  }
}
