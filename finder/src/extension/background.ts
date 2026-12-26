/**
 * The part of the extension without a page: it opens the form's tab, and passes messages between Nana's tab and it.
 *
 * The browser may stop this script at any moment and start it again for the next message, so which tab belongs to
 * which job is kept in session storage. That goes when the browser closes, and no page can read it.
 */
import type { Answer, Request } from "./messages";
import { siteOf } from "./sites";

interface OpenForm {
  form: number;
  nana: number;
}
type FromForm = { type: "ready" } | { type: "back" } | Answer;

const keyOf = (job: string): string => `form:${job}`;
const openForm = async (job: string): Promise<OpenForm | undefined> => (await chrome.storage.session.get(keyOf(job)))[keyOf(job)] as OpenForm | undefined;
async function jobIn(tab: number): Promise<{ job: string; open: OpenForm } | null> {
  const found = Object.entries((await chrome.storage.session.get(null)) as Record<string, OpenForm>).find(([, open]) => open.form === tab);
  return found ? { job: found[0].slice(keyOf("").length), open: found[1] } : null;
}
async function show(tab: number): Promise<void> {
  const shown = await chrome.tabs.update(tab, { active: true });
  if (shown) await chrome.windows.update(shown.windowId, { focused: true });
}

/** From Nana's own page. Returns what it should hear at once, or null. */
async function fromNana(request: Request, nana: number): Promise<Answer | null> {
  if (request.type === "hello") return { type: "hello", version: chrome.runtime.getManifest().version };
  const { job } = request;
  if (request.type === "open") {
    if (!siteOf(new URL(request.url))) return { type: "problem", job, reason: "The extension works only on Greenhouse, Lever and Ashby forms." };
    const old = await openForm(job);
    if (old) await chrome.tabs.remove(old.form).catch(() => undefined); // already closed
    const tab = await chrome.tabs.create({ url: "about:blank", active: true });
    // Known before the form loads, because the form asks for its job right away.
    await chrome.storage.session.set({ [keyOf(job)]: { form: tab.id!, nana } satisfies OpenForm });
    await chrome.tabs.update(tab.id!, { url: request.url });
    return null;
  }
  const open = await openForm(job);
  try {
    if (!open) return { type: "closed", job };
    if (request.type === "show") await show(open.form);
    else await chrome.tabs.sendMessage(open.form, request);
    return null;
  } catch {
    return { type: "closed", job }; // the tab is gone, or shows another page now
  }
}

/** From the form's page. It can only speak about the job its own tab was opened for. */
async function fromForm(message: FromForm, tab: number): Promise<{ job: string | null }> {
  const mine = await jobIn(tab);
  if (!mine || message.type === "ready") return { job: mine?.job ?? null };
  if (message.type === "back") await show(mine.open.nana).catch(() => undefined);
  else await chrome.tabs.sendMessage(mine.open.nana, { ...message, job: mine.job }).catch(() => undefined); // Nana's tab was closed
  return { job: mine.job };
}

chrome.runtime.onMessage.addListener((message: Request | FromForm, sender, reply) => {
  const tab = sender.tab?.id;
  if (tab === undefined || !sender.url) return false;
  const work = siteOf(new URL(sender.url)) ? fromForm(message as FromForm, tab) : fromNana(message as Request, tab);
  work.then(reply, (error: Error) => reply({ type: "problem", job: "job" in message ? message.job : "", reason: error.message }));
  return true; // the reply comes later
});

chrome.tabs.onRemoved.addListener((tab) => void jobIn(tab).then((mine) => mine && chrome.storage.session.remove(keyOf(mine.job))));
