/**
 * Runs on Greenhouse, Lever and Ashby pages. It does nothing at all unless Nana opened this very tab.
 */
import { Bar } from "./bar";
import { FormPage } from "./form-dom";
import type { Answer, Request } from "./messages";
import { siteOf } from "./sites";

const FORM_WAIT_MS = 20_000;
/** Forms go on building themselves after their first question shows. */
const SETTLE_MS = 1_000;
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function start(): Promise<void> {
  const site = siteOf(location);
  if (!site) return;
  const { job } = (await chrome.runtime.sendMessage({ type: "ready" })) as { job: string | null };
  if (!job) return;

  const form = new FormPage(site);
  const bar = new Bar(() => void chrome.runtime.sendMessage({ type: "back" }));
  const tell = (answer: Answer): Promise<unknown> => chrome.runtime.sendMessage(answer);

  chrome.runtime.onMessage.addListener((request: Request) => {
    if (request.type === "say") bar.say(request.text, request.back);
    if (request.type === "fill") {
      bar.say("filling in the form. Please wait a moment.");
      void form.fill(request.values, request.resume).then(async (results) => tell({ type: "filled", job, results, fields: await form.read() }));
    }
  });

  bar.say("reading the form.");
  for (const end = Date.now() + FORM_WAIT_MS; !form.isThere() && Date.now() < end; ) await wait(250);
  if (!form.isThere()) {
    bar.say("found no application form here.", true);
    await tell({ type: "problem", job, reason: "There is no application form on that page. The job may be closed, or the page asks for a sign-in or a check first. Please look at the tab that opened." });
    return;
  }
  await wait(SETTLE_MS);
  await tell({ type: "fields", job, fields: await form.read() });
}

void start();
