/** Google's own script: the sign-in button and the permission window. Loaded only when one of them is needed. */
const SCRIPT = 'https://accounts.google.com/gsi/client';

export interface TokenReply {
  access_token?: string;
  expires_in?: number;
  error?: string;
}
/** The part of Google's library that we use. */
export interface GoogleAccounts {
  id: {
    initialize(options: { client_id: string; callback: (reply: { credential?: string }) => void }): void;
    renderButton(parent: HTMLElement, options: Record<string, string>): void;
  };
  oauth2: {
    initTokenClient(options: {
      client_id: string;
      scope: string;
      login_hint?: string;
      prompt?: string;
      callback: (reply: TokenReply) => void;
      error_callback: (problem: { type: string }) => void;
    }): { requestAccessToken(): void };
    hasGrantedAllScopes(reply: TokenReply, scope: string): boolean;
  };
}
const library = (): GoogleAccounts | undefined => (globalThis as { google?: { accounts?: GoogleAccounts } }).google?.accounts;

let loading: Promise<GoogleAccounts> | null = null;

export function loadGoogle(): Promise<GoogleAccounts> {
  const there = library();
  if (there) return Promise.resolve(there);
  loading ??= new Promise<GoogleAccounts>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT;
    script.async = true;
    script.onload = () => {
      const google = library();
      if (google) resolve(google);
      else reject(new Error("Google's sign-in did not load."));
    };
    script.onerror = () => reject(new Error("Google's sign-in did not load. An ad blocker or a strict privacy setting can stop it."));
    document.head.append(script);
  }).catch((error: unknown) => {
    loading = null; // so that "Try again" really tries again
    throw error;
  });
  return loading;
}
