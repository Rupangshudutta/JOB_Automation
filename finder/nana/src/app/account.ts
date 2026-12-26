import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { describeError } from './describe-error';

export interface Me {
  email: string;
  name: string;
}
interface Config {
  open: boolean;
  googleClientId: string | null;
  /** Only on a tester's own computer: sign in with a name instead of Google. */
  testSignIn: boolean;
}

export type AccountState = 'loading' | 'closed' | 'signed-out' | 'signed-in' | 'failed';

/** Who is signed in. The session itself is a cookie that this page cannot read; the server says whose it is. */
@Injectable({ providedIn: 'root' })
export class Account {
  private readonly http = inject(HttpClient);

  private readonly config = signal<Config | null>(null);
  readonly me = signal<Me | null>(null);
  readonly state = signal<AccountState>('loading');
  readonly error = signal<string | null>(null);
  readonly busy = signal(false);
  readonly googleClientId = computed(() => this.config()?.googleClientId ?? null);
  readonly testSignIn = computed(() => this.config()?.testSignIn ?? false);

  async start(): Promise<void> {
    this.state.set('loading');
    this.error.set(null);
    try {
      const config = await firstValueFrom(this.http.get<Config>('/api/nana/config'));
      this.config.set(config);
      if (!config.open) return this.state.set('closed');
      this.enter(await firstValueFrom(this.http.get<Me>('/api/nana/me')));
    } catch (error) {
      if (error instanceof HttpErrorResponse && error.status === 401) return this.state.set('signed-out');
      this.error.set(describeError(error));
      this.state.set('failed');
    }
  }

  signInWithGoogle(credential: string): Promise<void> {
    return this.signIn({ credential });
  }

  signInAsTester(testName: string): Promise<void> {
    return this.signIn({ testName });
  }

  signOut(): Promise<void> {
    return this.leave('/api/nana/session');
  }

  /** Removes the account and everything stored with it. The caller has already asked the person to confirm. */
  deleteAccount(): Promise<void> {
    return this.leave('/api/nana/me');
  }

  private signIn(body: object): Promise<void> {
    return this.run(async () => this.enter(await firstValueFrom(this.http.post<Me>('/api/nana/session', body))));
  }

  private leave(address: string): Promise<void> {
    return this.run(async () => {
      await firstValueFrom(this.http.delete(address));
      this.me.set(null);
      this.state.set('signed-out');
    });
  }

  private enter(me: Me): void {
    this.me.set(me);
    this.state.set('signed-in');
  }

  private async run(work: () => Promise<void>): Promise<void> {
    if (this.busy()) return; // a second click while the first request is running
    this.busy.set(true);
    this.error.set(null);
    try {
      await work();
    } catch (error) {
      this.error.set(describeError(error));
    } finally {
      this.busy.set(false);
    }
  }
}
