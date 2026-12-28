/**
 * The part of the extension without a page: it opens the form's tab, passes messages between Nana's tab and it, and
 * answers the button in the browser's toolbar.
 *
 * The browser may stop this script at any moment and start it again for the next message, so which tab belongs to
 * which job is kept in session storage. That goes when the browser closes, and no page can read it.
 */
import { byHandSite } from "../agents/form-text";
import type { Hands } from "./form-page";
import type { Answer, Press, Request } from "./messages";
import { openingOf } from "./sites";

interface OpenJob {
  /** Nana's own tab. */
  nana: number;
  about: string;
  /** What Nana opened for it. */
  url: string | null;
  /** Where its form is, once one was read. */
  form: { tab: number; frame: number } | null;
}
type FromForm = { type: "ready" } | { type: "back" } | Answer;

const store = chrome.storage.session;
const get = async <T>(key: string): Promise<T | undefined> => (await store.get(key))[key] as T | undefined;
const getJob = (id: string): Promise<OpenJob | undefined> => get<OpenJob>(`job:${id}`);
const setJob = (id: string, job: OpenJob): Promise<void> => store.set({ [`job:${id}`]: job });
const jobOfTab = (tab: number): Promise<string | undefined> => get<string>(`tab:${tab}`);
const giveTab = (tab: number, id: string): Promise<void> => store.set({ [`tab:${tab}`]: id });

async function show(tab: number): Promise<void> {
  const shown = await chrome.tabs.update(tab, { active: true });
  if (shown) await chrome.windows.update(shown.windowId, { focused: true });
}
const tellNana = (tab: number, answer: Answer): Promise<unknown> => chrome.tabs.sendMessage(tab, answer).catch(() => undefined); // Nana's tab was closed

/** From Nana's own page. Returns what it should hear at once, or null. */
async function fromNana(request: Request, nana: number): Promise<Answer | null> {
  if (request.type === "hello") return { type: "hello", version: chrome.runtime.getManifest().version };
  const { job } = request;
  const old = await getJob(job);
  if (request.type === "current") {
    await setJob(job, { url: null, form: null, ...old, nana, about: request.about });
    await store.set({ current: job });
    return null;
  }
  if (request.type === "open") {
    if (new URL(request.url).protocol !== "https:") return { type: "problem", job, reason: "The job's address is not a safe one (https)." };
    if (old?.form) await chrome.tabs.remove(old.form.tab).catch(() => undefined); // already closed
    const tab = await chrome.tabs.create({ url: "about:blank", active: true });
    // Known before the form loads, because the form asks for its job right away.
    await setJob(job, { nana, about: request.about, url: request.url, form: { tab: tab.id!, frame: 0 } });
    await store.set({ current: job });
    await giveTab(tab.id!, job);
    await chrome.tabs.update(tab.id!, { url: request.url });
    return null;
  }
  try {
    if (!old?.form) return { type: "closed", job };
    if (request.type === "show") await show(old.form.tab);
    else await chrome.tabs.sendMessage(old.form.tab, request, { frameId: old.form.frame });
    return null;
  } catch {
    return { type: "closed", job }; // the tab is gone, or shows another page now
  }
}

/** From the form's page. It can only speak about the job its own tab belongs to. */
async function fromForm(message: FromForm, tab: number, frame: number, address: string): Promise<Press | null> {
  const id = await jobOfTab(tab);
  const job = id && (await getJob(id));
  if (!job) return null;
  if (message.type === "ready") return { job: id, about: job.about, sure: job.url !== null && openingOf(job.url) !== null && openingOf(job.url) === openingOf(address) };
  if (message.type === "back") await show(job.nana).catch(() => undefined);
  else {
    if (message.type === "fields") await setJob(id, { ...job, form: { tab, frame } });
    await tellNana(job.nana, { ...message, job: id } as Answer);
  }
  return null;
}

/** The addresses of Nana's own page, as the manifest has them. */
const NANA = chrome.runtime.getManifest().content_scripts![0]!.matches!.map((match) => match.replace(/\*$/, ""));
const isNana = (address: string): boolean => NANA.some((start) => address.startsWith(start));

chrome.runtime.onMessage.addListener((message: Request | FromForm, sender, reply) => {
  const tab = sender.tab?.id;
  if (tab === undefined || !sender.url) return false;
  const work = isNana(sender.url) ? fromNana(message as Request, tab) : fromForm(message as FromForm, tab, sender.frameId ?? 0, sender.url);
  work.then(reply, (error: Error) => reply({ type: "problem", job: "job" in message ? message.job : "", reason: error.message }));
  return true; // the reply comes later
});

// ── the button in the toolbar ────────────────────────────────────────────────

type WithHands = typeof globalThis & { nana: Hands };

/** Fills the form on the page the person looks at. The press itself is what lets the extension work on that one page. */
async function pressed(tab: chrome.tabs.Tab): Promise<void> {
  const id = tab.id!;
  const address = tab.url ?? "";
  if (isNana(address)) return;
  const own = await jobOfTab(id);
  const jobId = own ?? (await get<string>("current"));
  const job = jobId && (await getJob(jobId));
  const forbidden = byHandSite(address);
  if (forbidden) {
    if (!job) return;
    await tellNana(job.nana, { type: "problem", job: jobId, reason: `${forbidden} doesn't allow tools on its pages, and can restrict your account. Fill in that form yourself. Your details and resume are below.` });
    return show(job.nana);
  }
  if (job) {
    await giveTab(id, jobId);
    const press: Press = { job: jobId, about: job.about, sure: own === jobId };
    // First the frames that know their form: also Greenhouse's or Lever's own frame inside a company's page.
    if (await chrome.tabs.sendMessage(id, { type: "press", ...press }).catch(() => false)) return;
  }

  await chrome.scripting.executeScript({ target: { tabId: id, allFrames: true }, files: ["form-page.js"] });
  const say = (text: string) => chrome.scripting.executeScript({ target: { tabId: id }, func: (words: string) => (globalThis as WithHands).nana.say(words), args: [text] });
  if (!job) return void (await say("open your job in Nana first and approve its resume. Then press this button again on the form."));
  const seen = await chrome.scripting.executeScript({ target: { tabId: id, allFrames: true }, func: () => (globalThis as WithHands).nana.look() });
  const best = seen.filter((frame) => frame.result).sort((a, b) => b.result!.questions - a.result!.questions)[0];
  // One lonely box is more likely a newsletter than an application, unless Nana led here.
  if ((best?.result!.questions ?? 0) < (own ? 1 : 2)) {
    const signIn = seen.some((frame) => frame.result?.signIn);
    return void (await say(signIn ? "this page wants you to sign in or sign up. Do that yourself, go to the application form, and press the button again." : "found no application form here. Go to the form, and press the button again."));
  }
  const press: Press = { job: jobId!, about: job.about, sure: own === jobId };
  await chrome.scripting.executeScript({ target: { tabId: id, frameIds: [best!.frameId] }, func: (wanted: Press) => (globalThis as WithHands).nana.press(wanted), args: [press] });
}

chrome.action.onClicked.addListener((tab) => {
  // The browser's own pages and its store are closed to every extension.
  pressed(tab).catch(() => chrome.action.setBadgeText({ tabId: tab.id, text: "no" }));
});

// ── which tab belongs to which job ───────────────────────────────────────────

// "Apply" on a posting often opens the form in one more tab.
chrome.tabs.onCreated.addListener((tab) => {
  if (tab.openerTabId === undefined) return;
  void jobOfTab(tab.openerTabId).then((job) => (job ? giveTab(tab.id!, job) : undefined));
});
chrome.tabs.onRemoved.addListener((tab) => void store.remove(`tab:${tab}`));
