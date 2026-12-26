import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';

const SCRIPT = 'https://accounts.google.com/gsi/client';

/** The part of Google's library that we use. */
interface GoogleIdentity {
  initialize(options: { client_id: string; callback: (reply: { credential?: string }) => void }): void;
  renderButton(parent: HTMLElement, options: Record<string, string>): void;
}
const library = (): GoogleIdentity | undefined =>
  (globalThis as { google?: { accounts?: { id?: GoogleIdentity } } }).google?.accounts?.id;

let loading: Promise<GoogleIdentity> | null = null;

/** Google's own script draws the button and does the sign-in, so a password is only ever typed on Google's page. */
function loadGoogle(): Promise<GoogleIdentity> {
  loading ??= new Promise<GoogleIdentity>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT;
    script.async = true;
    script.onload = () => {
      const google = library();
      if (google) resolve(google);
      else reject(new Error('The script has no sign-in.'));
    };
    script.onerror = () => reject(new Error('The script did not load.'));
    document.head.append(script);
  }).catch((error: unknown) => {
    loading = null; // so that "Try again" really tries again
    throw error;
  });
  return loading;
}

@Component({
  selector: 'app-google-button',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div #place></div>
    @if (failed()) {
      <p class="note" role="alert">
        Google's sign-in button did not load. An ad blocker or a strict privacy setting can stop it.
        <button type="button" class="ghost" (click)="show()">Try again</button>
      </p>
    }
  `,
})
export class GoogleButton {
  readonly clientId = input.required<string>();
  /** The signed token for our server to check. */
  readonly credential = output<string>();

  protected readonly failed = signal(false);
  private readonly place = viewChild.required<ElementRef<HTMLElement>>('place');

  constructor() {
    afterNextRender(() => void this.show());
  }

  protected async show(): Promise<void> {
    this.failed.set(false);
    try {
      const google = await loadGoogle();
      google.initialize({
        client_id: this.clientId(),
        callback: ({ credential }) => {
          if (credential) this.credential.emit(credential);
        },
      });
      google.renderButton(this.place().nativeElement, { theme: 'outline', size: 'large', text: 'continue_with' });
    } catch {
      this.failed.set(true);
    }
  }
}
