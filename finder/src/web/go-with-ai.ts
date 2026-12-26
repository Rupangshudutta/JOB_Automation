/** The Go with AI button: checks that Nana has what it needs, then opens it. Nana searches and does the rest. */
import { isLimit, LEAST_LIMIT, loadRun, MOST_LIMIT, saveRun } from "./run-limit";

/** "find" tells Nana to look for jobs at once. */
export const NANA_ADDRESS = "/nana/?find";

/** What the button needs from the rest of the page. */
export interface GoPage {
  hasAi(): boolean;
  openAiSettings(): void;
  /** Throws a sentence when the search choices are not complete. */
  checkSearch(): void;
  /** Saves everything where Nana reads it. False when the browser refuses. */
  remember(): boolean;
  open(address: string): void;
}

export function wireGoWithAi(page: GoPage): void {
  const button = document.getElementById("go-ai") as HTMLButtonElement;
  const status = document.getElementById("search-status")!;
  const limit = document.getElementById("run-tokens") as HTMLInputElement;
  const say = (text: string, error = false): void => {
    status.textContent = text;
    status.classList.toggle("error", error);
  };

  limit.value = String(loadRun().limit);
  limit.addEventListener("change", () => {
    if (isLimit(limit.valueAsNumber)) saveRun({ ...loadRun(), limit: limit.valueAsNumber });
  });

  button.addEventListener("click", async () => {
    if (!page.hasAi()) {
      say("Choose the AI that Nana should use, press Save, then press Go with AI again.", true);
      return page.openAiSettings();
    }
    button.disabled = true;
    try {
      page.checkSearch();
      if (!isLimit(limit.valueAsNumber)) throw new Error(`The limit of AI tokens must be between ${LEAST_LIMIT.toLocaleString("en")} and ${MOST_LIMIT.toLocaleString("en")}.`);
      say("Opening Nana…");
      const response = await fetch("/api/nana/config").catch(() => null);
      if (!response?.ok) throw new Error("Nana did not answer. Check your internet connection and try again.");
      if (!((await response.json()) as { open: boolean }).open) throw new Error("Nana is not open yet. Find jobs works as usual.");
      if (!page.remember()) throw new Error("This browser does not let the page save your profile, so Nana could not read it. Leave the private window, or allow site data, and try again.");
      saveRun({ limit: limit.valueAsNumber, spent: 0 });
      page.open(NANA_ADDRESS);
      say("");
    } catch (error) {
      say((error as Error).message, true);
    } finally {
      button.disabled = false;
    }
  });
}
