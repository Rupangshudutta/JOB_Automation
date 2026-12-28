import { Injectable, computed, signal } from '@angular/core';
import { Subject } from 'rxjs';
import { FROM_EXTENSION, TO_EXTENSION, type Answer, type Request } from '../../../src/extension/messages';

const HELLO_MS = 700;
/** The first version with a button that works on any form. */
const WITH_BUTTON = [1, 1];

/** The line to the browser extension. On a phone, or before it is installed, nobody answers. */
@Injectable({ providedIn: 'root' })
export class Extension {
  /** Its version, null when it is not there, undefined while nobody has asked. */
  readonly version = signal<string | null | undefined>(undefined);
  /** It is there, but from before it had its button. Loaded by hand, it does not update itself. */
  readonly old = computed(() => {
    const [major = 0, minor = 0] = (this.version() ?? '').split('.').map(Number);
    return Boolean(this.version()) && (major < WITH_BUTTON[0]! || (major === WITH_BUTTON[0]! && minor < WITH_BUTTON[1]!));
  });
  readonly answers = new Subject<Answer>();

  constructor() {
    window.addEventListener('message', (event: MessageEvent<{ channel?: string; answer?: Answer } | null>) => {
      if (event.source !== window || event.origin !== location.origin || event.data?.channel !== FROM_EXTENSION || !event.data.answer) return;
      const { answer } = event.data;
      if (answer.type === 'hello') this.version.set(answer.version);
      else this.answers.next(answer);
    });
  }

  async isThere(): Promise<boolean> {
    this.send({ type: 'hello' });
    for (let waited = 0; waited < HELLO_MS && !this.version(); waited += 50) await new Promise((resolve) => setTimeout(resolve, 50));
    if (!this.version()) this.version.set(null);
    return this.version() !== null;
  }

  send(request: Request): void {
    window.postMessage({ channel: TO_EXTENSION, request }, location.origin);
  }
}
