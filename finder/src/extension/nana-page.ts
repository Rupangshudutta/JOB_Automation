/** Runs on Nana's own page, and carries messages between the page and the extension. */
import { FROM_EXTENSION, TO_EXTENSION, type Answer, type Request } from "./messages";

const pass = (answer: Answer): void => window.postMessage({ channel: FROM_EXTENSION, answer }, location.origin);

window.addEventListener("message", (event: MessageEvent<{ channel?: string; request?: Request } | null>) => {
  if (event.source !== window || event.origin !== location.origin || event.data?.channel !== TO_EXTENSION || !event.data.request) return;
  void chrome.runtime.sendMessage(event.data.request).then((answer: Answer | null) => answer && pass(answer));
});
chrome.runtime.onMessage.addListener((answer: Answer) => pass(answer));
