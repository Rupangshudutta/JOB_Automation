import { Injectable, signal } from '@angular/core';
import { Subject } from 'rxjs';
import { FROM_EXTENSION, TO_EXTENSION, type Answer, type Request } from '../../../src/extension/messages';

const HELLO_MS = 700;

/** The line to the browser extension. On a phone, or before it is installed, nobody answers. */
@Injectable({ providedIn: 'root' })
export class Extension {
  /** Its version, null when it is not there, undefined while nobody has asked. */
  readonly version = signal<string | null | undefined>(undefined);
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
