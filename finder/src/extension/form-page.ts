/**
 * Works on the page with the form. It does nothing until Nana opened this tab, or the person pressed Nana's button on it.
 *
 * On Greenhouse, Lever and Ashby pages the browser loads it by itself. On any other page only the button does, and only
 * for that one page.
 */
import { Bar } from "./bar";
import { look } from "./form-any";
import { FormPage } from "./form-dom";
import type { Answer, Press, Request } from "./messages";
import { siteOf } from "./sites";

const FORM_WAIT_MS = 20_000;
/** Forms go on building themselves after their first question shows. */
const SETTLE_MS = 1_000;
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
/** Many company pages show the form of Greenhouse or Lever in a frame of their own page. */
const inFrame = window !== window.top;

export class Hands {
  private bar: Bar | null = null;
  private form: FormPage | null = null;
  private busy = false;

  /** What the button wants to know of every frame of a page, to choose the one with the form. */
  readonly look = look;

  constructor() {
    chrome.runtime.onMessage.addListener((message: Request | ({ type: "press" } & Press), _sender, reply) => {
      if (message.type === "say") this.say(message.text, message.back);
      if (message.type === "fill") void this.fill(message);
      if (message.type === "press" && this.knows()) {
        this.press(message);
        reply(true);
      }
    });
  }

  /** The page is one of the sites with a layout, or the button worked here before. */
  private knows(): boolean {
    const site = siteOf(location);
    return this.form !== null || (site !== null && new FormPage(site).isThere());
  }

  say(text: string, back = false): void {
    this.bar ??= new Bar(() => void chrome.runtime.sendMessage({ type: "back" }), inFrame);
    this.bar.say(text, back);
  }

  /** When the page of a known site has loaded. */
  async arrive(): Promise<void> {
    const press = (await chrome.runtime.sendMessage({ type: "ready" })) as Press | null;
    if (!press) return;
    if (press.sure) this.say(`reading the form for ${press.about}.`);
    const form = new FormPage(siteOf(location));
    for (const end = Date.now() + FORM_WAIT_MS; !form.isThere() && Date.now() < end; ) await wait(250);
    if (form.isThere()) {
      await wait(SETTLE_MS);
      this.press(press);
    } else if (press.sure) {
      this.say("found no application form here.", true);
      const reason = "There is no application form on that page. The job may be closed, or the page asks for a sign-in or a check first. Please look at the tab that opened.";
      await this.tell({ type: "problem", job: press.job, reason });
    }
  }

  press(press: Press): void {
    if (press.sure) void this.read(press);
    else {
      this.say(`is this the form for ${press.about}?`);
      this.bar!.ask("Fill it in", () => void this.read(press));
    }
  }

  private async read({ job, about }: Press): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      this.say(`reading the form for ${about}.`);
      const again = this.form !== null; // then the person may have typed something since
      if (!this.form) {
        const known = new FormPage(siteOf(location));
        this.form = known.isThere() ? known : new FormPage(null);
      }
      await this.tell({ type: "fields", job, fields: await this.form.read(again) });
    } finally {
      this.busy = false;
    }
  }

  private async fill({ job, values, resume }: Extract<Request, { type: "fill" }>): Promise<void> {
    if (!this.form) return;
    this.say("filling in the form. Please wait a moment.");
    const results = await this.form.fill(values, resume);
    await this.tell({ type: "filled", job, results, fields: await this.form.read() });
  }

  private tell(answer: Answer): Promise<unknown> {
    return chrome.runtime.sendMessage(answer);
  }
}

// The button runs this file again on a page that has it already.
const page = globalThis as { nana?: Hands };
if (!page.nana) {
  page.nana = new Hands();
  if (siteOf(location)) void page.nana.arrive();
}
