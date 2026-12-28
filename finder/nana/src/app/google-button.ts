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
import { loadGoogle } from './google';

/** Google's own button, so a password is only ever typed on Google's page. */
@Component({
  selector: 'app-google-button',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Google draws its button in a light frame. On a dark page the browser would put a white box behind it.
  styles: `
    :host {
      display: block;
      margin-bottom: 12px;
    }
    div {
      color-scheme: light;
    }
  `,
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
      google.id.initialize({
        client_id: this.clientId(),
        callback: ({ credential }) => {
          if (credential) this.credential.emit(credential);
        },
      });
      google.id.renderButton(this.place().nativeElement, { theme: 'outline', size: 'large', text: 'continue_with' });
    } catch {
      this.failed.set(true);
    }
  }
}
