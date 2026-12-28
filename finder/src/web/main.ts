/**
 * The page's behaviour. Plain TypeScript, no framework. Without a resume it asks for one. With a resume
 * the profile and the search are on the left and the results on the right. Also the AI settings drawer.
 *
 * Safety rule for this file: text from resumes, job sources or an LLM is only
 * ever set with textContent (never innerHTML), and links are allowed only when
 * they are http(s), so a hostile job posting cannot run script on this page.
 */
import { extractProfile } from "../core/profile";
import type { CandidateProfile, JobMatch, LlmFit, SearchResponse, SourceStatus } from "../core/types";
import { scoreBand } from "../core/score";
import { NEAR_WORK, SAME_WORK } from "../core/work";
import { profileWithLlm, rerankWithLlm } from "./ai";
import { extractText } from "./extract";
import { clearFound, saveFound } from "./found";
import { wireGoWithAi } from "./go-with-ai";
import {
  clearSettings, DEFAULT_SETTINGS, defaultPreset, isLoopback, loadSettings, normalizeBaseUrl, presetFor, PRESETS, saveSettings,
  type ClientOptions, type LlmMode, type LlmProvider, type LlmSettings, type Preset,
} from "./llm";
import { createProvider } from "./provider";
import { saveHunterKey } from "./hunter-key";
import { clearRun } from "./run-limit";
import { clearSaved, loadSaved, profileFromFields, save, searchBody, type SavedState } from "./saved";

// ── tiny DOM helpers ─────────────────────────────────────────────────────────

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`missing #${id}`);
  return element as T;
};

function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<Record<string, string>> = {}, ...children: (Node | string | null)[]): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) if (value !== undefined) element.setAttribute(key, value);
  for (const child of children) if (child !== null) element.append(child);
  return element;
}

function safeHref(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function setStatus(id: string, message: string, error = false): void {
  const element = $(id);
  element.textContent = message;
  element.classList.toggle("error", error);
}


// ── state ────────────────────────────────────────────────────────────────────

let resumeText = "";
let resumeName = "";
let profile: CandidateProfile | null = null;
let lastMatches: JobMatch[] = [];
let llmFits = new Map<string, LlmFit>();
let settings: LlmSettings = loadSettings();
let turnstileToken: string | null = null;
let turnstileWidget: string | null = null;

function provider(options: ClientOptions = {}): LlmProvider | null {
  if (settings.mode === "none") return null;
  try {
    return createProvider(settings, options);
  } catch {
    return null; // Saved before the address was checked. The AI settings button says it needs setup.
  }
}

/**
 * Runs one AI job from a button. While it works, the button reads "Stop" and the status counts the seconds,
 * because a local model can take minutes. `work` returns the sentence to end on.
 */
function wireAiJob(buttonId: string, statusId: string, failed: string, work: (llm: LlmProvider, say: (text: string) => void) => Promise<string>): void {
  const button = $<HTMLButtonElement>(buttonId);
  const label = button.textContent;
  let running: AbortController | null = null;
  button.addEventListener("click", async () => {
    if (running) return running.abort();
    running = new AbortController();
    let step = "Waiting for your model…";
    let progress = "";
    const started = Date.now();
    const show = () => setStatus(statusId, `${step} ${Math.round((Date.now() - started) / 1000)} s${progress ? `, ${progress}` : ""}`);
    const llm = provider({ signal: running.signal, onProgress: (text) => (progress = text) });
    const timer = setInterval(show, 1000);
    button.textContent = "Stop";
    show();
    try {
      if (!llm) throw new Error("Open AI settings and choose a provider first.");
      setStatus(statusId, await work(llm, (text) => { step = text; progress = ""; show(); }));
    } catch (error) {
      setStatus(statusId, `${failed} ${(error as Error).message}`, true);
    } finally {
      clearInterval(timer);
      running = null;
      button.textContent = label;
    }
  });
}

// ── step 1: resume ───────────────────────────────────────────────────────────

async function useResume(text: string, source: string): Promise<void> {
  resumeText = text;
  resumeName = source;
  profile = extractProfile(text);
  showProfile(profile);
  setStatus("resume-status", `Read ${text.length.toLocaleString()} characters. Check your profile below.`);
  showSteps();
  editProfile(true);
  remember();
}

function showSteps(): void {
  if (!$("start").hidden) {
    $("start").hidden = true;
    $("find").hidden = false;
    // The same drop box, now for another resume.
    $("replace").append($("add-resume"));
    $("replace").before($("resume-status"));
  }
  $<HTMLDetailsElement>("replace").open = false;
  $("profile-card").hidden = false;
  $("search-card").hidden = false;
  $("ai-profile").hidden = !provider();
}

async function onFile(file: File | undefined): Promise<void> {
  if (!file) return;
  setStatus("resume-status", `Reading ${file.name}…`);
  try {
    await useResume(await extractText(file), file.name);
  } catch (error) {
    setStatus("resume-status", (error as Error).message, true);
  }
}

function wireResume(): void {
  const input = $<HTMLInputElement>("file");
  input.addEventListener("change", () => void onFile(input.files?.[0]));
  const drop = $("drop");
  drop.addEventListener("dragover", (event) => {
    event.preventDefault();
    drop.classList.add("over");
  });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (event) => {
    event.preventDefault();
    drop.classList.remove("over");
    void onFile(event.dataTransfer?.files?.[0]);
  });
  $("use-paste").addEventListener("click", () => {
    const text = $<HTMLTextAreaElement>("paste").value.trim();
    if (text.length < 50) return setStatus("resume-status", "Please paste a bit more of your resume.", true);
    void useResume(text, "the pasted text");
  });
}

// ── step 2: profile ──────────────────────────────────────────────────────────

function showProfile(value: CandidateProfile): void {
  $<HTMLInputElement>("p-headline").value = value.headline ?? "";
  $<HTMLInputElement>("p-years").value = value.totalYears === null ? "" : String(value.totalYears);
  $<HTMLInputElement>("p-roles").value = value.targetRoles.join(", ");
  $<HTMLTextAreaElement>("p-skills").value = value.skills.map((skill) => skill.name).join(", ");
}

/** The fields, or the short view of them. */
function editProfile(open: boolean): void {
  $("profile-fields").hidden = !open;
  $("profile-short").hidden = open;
  $("edit-profile").textContent = open ? "Done" : "Edit";
  $("edit-profile").setAttribute("aria-expanded", String(open));
}

/** Everything on the left that repeats in a few words what is typed or ticked. */
function describe(): void {
  const { headline, targetRoles, totalYears, skills } = readProfile();
  const { mode, text, where, how, unclear, days } = searchChoices();
  $("resume-title").textContent = resumeName ? resumeName.charAt(0).toUpperCase() + resumeName.slice(1) : "Your resume";
  $("profile-line").textContent = [headline ?? targetRoles[0] ?? "No role yet", totalYears !== null && `${totalYears} ${totalYears === 1 ? "year" : "years"}`].filter(Boolean).join(", ");
  const shown = skills.slice(0, SKILLS_SHOWN).map((skill) => h("li", { class: "tag" }, skill.name));
  if (skills.length > SKILLS_SHOWN) shown.push(h("li", { class: "tag" }, `${skills.length - SKILLS_SHOWN} more`));
  $("profile-skills").replaceChildren(...shown);
  $("more-line").textContent = `Posted ${days ? `in the last ${days} days` : "any time"}, unclear places ${unclear ? "too" : "left out"}`;
  $("search-line").textContent = [
    mode === "auto" ? "My profile" : text.trim(),
    where.map((item) => ({ india: "India", international: "International" })[item]).join(", ") || "Anywhere",
    how.map((item) => ({ remote: "Remote / WFH", hybrid: "Hybrid", office: "Office" })[item]).join(", "),
  ].filter(Boolean).join(" · ");
}
const SKILLS_SHOWN = 10;

const readProfile = (): CandidateProfile => profileFromFields(typedFields(), profile);

function wireProfile(): void {
  $("edit-profile").addEventListener("click", () => editProfile($("profile-fields").hidden));
  wireAiJob("ai-profile", "profile-status", "AI could not read the resume.", async (llm, say) => {
    say("Your model is reading the resume…");
    const { profile: fromLlm, readChars } = await profileWithLlm(llm, resumeText);
    const current = readProfile();
    // Keep anything the user typed; add what the model found.
    const names = new Map([...fromLlm.skills, ...current.skills].map((skill) => [skill.name.toLowerCase(), skill]));
    profile = {
      headline: current.headline ?? fromLlm.headline,
      targetRoles: [...new Set([...current.targetRoles, ...fromLlm.targetRoles])].slice(0, 8),
      skills: [...names.values()].slice(0, 80),
      totalYears: current.totalYears ?? fromLlm.totalYears,
      seniority: current.seniority ?? fromLlm.seniority,
      homeCountry: current.homeCountry ?? fromLlm.homeCountry,
    };
    showProfile(profile);
    remember();
    const cut = readChars < resumeText.length ? ` It read the first ${readChars.toLocaleString()} of ${resumeText.length.toLocaleString()} characters.` : "";
    return `Added what your model found. Please check it.${cut}`;
  });
}

// ── remembering between visits ───────────────────────────────────────────────

const FIELD_IDS = { headline: "p-headline", years: "p-years", roles: "p-roles", skills: "p-skills" } as const;
const field = (name: keyof typeof FIELD_IDS) => $<HTMLInputElement>(FIELD_IDS[name]);
const typedFields = (): SavedState["fields"] => ({ headline: field("headline").value, years: field("years").value, roles: field("roles").value, skills: field("skills").value });
const searchChoices = (): SavedState["search"] => ({
  mode: (checked("mode")[0] ?? "auto") as SavedState["search"]["mode"],
  text: $<HTMLInputElement>("s-text").value,
  where: checked("where") as SavedState["search"]["where"],
  how: checked("how") as SavedState["search"]["how"],
  unclear: $<HTMLInputElement>("s-unclear").checked,
  days: $<HTMLSelectElement>("s-days").value,
});

/** Saves the resume text, the profile form as typed and the search choices in this browser. False when it refuses. */
function remember(): boolean {
  if (!profile) return false;
  describe();
  const saved = save({
    version: 1,
    resume: { name: resumeName, text: resumeText },
    draft: profile,
    fields: typedFields(),
    search: searchChoices(),
  });
  $("saved-row").hidden = !saved;
  return saved;
}

function restore(): void {
  const saved = loadSaved();
  if (!saved) return;
  resumeText = saved.resume.text;
  resumeName = saved.resume.name;
  profile = saved.draft;
  for (const name of Object.keys(FIELD_IDS) as (keyof typeof FIELD_IDS)[]) field(name).value = saved.fields[name];
  const tick = (name: string, values: readonly string[]) => {
    for (const input of document.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)) input.checked = values.includes(input.value);
  };
  tick("mode", [saved.search.mode]);
  tick("where", saved.search.where);
  tick("how", saved.search.how);
  $<HTMLInputElement>("s-text").value = saved.search.text;
  $<HTMLInputElement>("s-unclear").checked = saved.search.unclear;
  $<HTMLSelectElement>("s-days").value = saved.search.days;
  showSearchText();
  showSteps();
  describe();
  setStatus("resume-status", "From your last visit.");
  $("saved-row").hidden = false;
}

function wireSaved(): void {
  for (const card of ["profile-card", "search-card"]) {
    $(card).addEventListener("input", remember);
    $(card).addEventListener("change", remember);
  }
  $("clear-saved").addEventListener("click", () => {
    if (!confirm("Clear your resume, profile, search choices and AI settings (API keys included) from this browser?")) return;
    clearSaved();
    clearFound();
    clearSettings();
    clearRun();
    saveHunterKey("");
    location.reload();
  });
}

// ── step 3: search ───────────────────────────────────────────────────────────

const checked = (name: string): string[] =>
  [...document.querySelectorAll<HTMLInputElement>(`input[name="${name}"]:checked`)].map((input) => input.value);

function showSearchText(): void {
  const mode = checked("mode")[0];
  const text = $<HTMLInputElement>("s-text");
  text.hidden = mode === "auto";
  text.placeholder = mode === "headline" ? "For example: Full-stack TypeScript, Angular and Node.js" : "For example: Salesforce CPQ Developer";
}

function wireSearch(): void {
  for (const radio of document.querySelectorAll<HTMLInputElement>('input[name="mode"]')) radio.addEventListener("change", showSearchText);
  $("search").addEventListener("click", () => void runSearch());
  $("unfold").addEventListener("click", () => $("side").classList.remove("folded"));
}

async function runSearch(): Promise<void> {
  profile = readProfile();
  const choices = searchChoices();
  let body: Record<string, unknown>;
  try {
    body = searchBody(profile, choices, 30);
  } catch (error) {
    return cannotSearch((error as Error).message);
  }
  const button = $<HTMLButtonElement>("search");
  button.disabled = true;
  setStatus("search-status", "Searching…");
  try {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (turnstileToken) headers["X-Turnstile-Token"] = turnstileToken;
    const response = await fetch("/api/search", { method: "POST", headers, body: JSON.stringify(body) });
    const data = (await response.json()) as SearchResponse & { error?: string };
    if (!response.ok) throw new Error(data.error ?? `Search failed (${response.status}).`);
    lastMatches = data.matches;
    saveFound(lastMatches);
    llmFits = new Map();
    renderResults();
    renderSources(data.sources);
    renderElsewhere(choices.mode === "auto" ? (profile.targetRoles[0] ?? profile.headline ?? "") : choices.text.trim());
    setStatus("search-status", data.matches.length ? `${data.matches.length} matches from ${data.candidates} candidates.${data.repeats ? ` ${data.repeats} repeated listings were left out.` : ""}` : "No matches yet. Try ticking more boxes or 'Include unclear'.");
    $("results-title").textContent = data.matches.length ? `${data.matches.length} ${data.matches.length === 1 ? "job fits" : "jobs fit"} you` : "No matches yet";
    $("results-card").hidden = false;
    $("no-results").hidden = true;
    describe();
    showOnPhone(data.matches.length > 0);
    $("ai-rank").hidden = !provider() || data.matches.length === 0;
  } catch (error) {
    return cannotSearch((error as Error).message);
  } finally {
    button.disabled = false;
    resetTurnstile();
  }
}

/** On a phone the choices fold to one line, so that the results are on the screen (styles.css has the same width). */
function showOnPhone(found: boolean): void {
  $("side").classList.toggle("folded", found);
  if (!found || !matchMedia("(max-width: 860px)").matches) return;
  $("side").scrollIntoView();
  $("results-title").focus({ preventScroll: true });
}

function cannotSearch(reason: string): void {
  setStatus("search-status", reason, true);
}

// ── results ──────────────────────────────────────────────────────────────────

function skillTags(names: string[], have: boolean): HTMLElement[] {
  return names.slice(0, 12).map((name) => h("li", { class: have ? "tag good" : "tag" }, have ? name : `No ${name}`));
}

/** Why a job with matching skills still scores low. */
function workNote(work: number): string {
  if (work === SAME_WORK) return "";
  return work === NEAR_WORK ? ". Near your line of work, so it ranks lower" : ". Another line of work, so it ranks much lower";
}

function renderResults(): void {
  const list = $("results");
  list.replaceChildren();
  const ordered = [...lastMatches].sort((a, b) => (llmFits.get(b.job.id)?.score ?? b.score) - (llmFits.get(a.job.id)?.score ?? a.score));
  for (const match of ordered) {
    const fit = llmFits.get(match.job.id);
    const score = fit?.score ?? match.score;
    const apply = safeHref(match.job.applyUrl);
    const credit = safeHref(match.job.sourceCredit.url);
    const posted = match.job.postedAt ? new Date(match.job.postedAt).toLocaleDateString() : "date not stated";
    const reasons = fit?.reasons.length ? h("ul", { class: "why" }, ...fit.reasons.map((reason) => h("li", {}, reason))) : null;
    const breakdown = `Skills ${Math.round(match.breakdown.skills * 100)}%, title ${Math.round(match.breakdown.title * 100)}%, seniority ${Math.round(match.breakdown.seniority * 100)}%, recency ${Math.round(match.breakdown.recency * 100)}%${workNote(match.breakdown.work)}`;
    const excerpt = match.job.excerpt.trim();
    list.append(
      h(
        "li",
        { class: "job" },
        h("div", { class: `score ${scoreBand(score)}`, title: fit ? "AI score" : breakdown }, h("span", { class: "visually-hidden" }, "Match score "), String(score)),
        h(
          "div",
          {},
          h("h3", {}, match.job.title),
          h(
            "p",
            { class: "muted small" },
            `${match.job.company} · ${match.scopeReason} · ${posted}`,
            credit ? " · from " : null,
            credit ? h("a", { class: `credit${match.job.source === "adzuna" ? " adzuna" : ""}`, href: credit, target: "_blank", rel: "noopener noreferrer nofollow" }, match.job.sourceCredit.label) : null,
          ),
          h("ul", { class: "tags", "aria-label": "Your skills in this job" }, ...skillTags(match.matchedSkills, true), ...skillTags(fit?.missing.length ? fit.missing : match.missingSkills, false)),
          reasons,
          h(
            "details",
            {},
            h("summary", {}, fit ? "Scored by your AI model. See the posting" : "Why this score, and the posting"),
            h("p", { class: "small" }, breakdown),
            match.alsoIn?.length ? h("p", { class: "small" }, `Also listed in: ${match.alsoIn.join(", ")}`) : null,
            excerpt ? h("p", { class: "small" }, excerpt) : null,
          ),
        ),
        apply ? h("a", { class: "apply ghost", href: apply, target: "_blank", rel: "noopener noreferrer nofollow" }, "Apply on their site") : null,
      ),
    );
  }
}

function renderSources(sources: SourceStatus[]): void {
  const list = $("sources");
  list.replaceChildren(
    ...sources.map((source) => {
      const when = source.lastRunAt ? new Date(source.lastRunAt).toLocaleString() : "not run yet";
      const detail = source.lastError ? ` (${source.lastError})` : source.lastCount !== null ? ` (${source.lastCount} jobs)` : "";
      return h("li", {}, `${source.unit}: ${source.status}, ${when}${detail}`);
    }),
  );
}

/** Links out to big job sites with the same words. We never scrape them; the visitor searches there themselves. */
function renderElsewhere(words: string): void {
  const element = $("elsewhere");
  element.replaceChildren();
  if (!words) return;
  const query = encodeURIComponent(words);
  element.append(
    "Also search these sites yourself: ",
    h("a", { href: `https://www.linkedin.com/jobs/search/?keywords=${query}&location=India`, target: "_blank", rel: "noopener noreferrer" }, "LinkedIn"),
    ", ",
    h("a", { href: `https://www.google.com/search?q=${query}+jobs&ibp=htl;jobs`, target: "_blank", rel: "noopener noreferrer" }, "Google Jobs"),
    ".",
  );
}

function wireRerank(): void {
  wireAiJob("ai-rank", "rank-status", "AI ranking stopped.", async (llm, say) => {
    if (!profile) throw new Error("Search first.");
    say("Your model is scoring the best matches…");
    const ranked = [...lastMatches].sort((a, b) => b.score - a.score);
    const matchesAtStart = lastMatches;
    await rerankWithLlm(llm, profile, ranked, (fits, done, total) => {
      if (lastMatches !== matchesAtStart) throw new Error("You searched again. Press the button to rank the new results.");
      for (const [id, fit] of fits) llmFits.set(id, fit);
      renderResults();
      if (done < total) say(`Your model has scored ${done} of ${total}…`);
    });
    const rest = lastMatches.length - llmFits.size;
    return `Your model scored ${llmFits.size} jobs.${rest > 0 ? ` The other ${rest} keep their code score.` : ""}`;
  });
}

// ── AI settings dialog ───────────────────────────────────────────────────────

function aiLabel(): string {
  if (settings.mode === "none") return "off";
  if (!provider()) return "needs setup";
  const name = presetFor(settings.baseUrl)?.label ?? (settings.mode === "local" ? "local model" : "your key");
  return settings.model ? `${name}, ${settings.model}` : name;
}

function showAiState(): void {
  $("ai-label").textContent = aiLabel();
  const button = $("open-ai");
  button.classList.toggle("ai-on", provider() !== null);
  button.classList.toggle("ai-off", provider() === null);
  $("ai-profile").hidden = !provider() || !resumeText;
  $("ai-rank").hidden = !provider() || lastMatches.length === 0;
}

const KEY_DROPPED = "The address changed, so the key was removed: it belongs to the other provider. Paste the key for this one if it needs one.";

function wireAiDialog(): void {
  const dialog = $<HTMLDialogElement>("ai-dialog");
  const preset = $<HTMLSelectElement>("ai-preset");
  const base = $<HTMLInputElement>("ai-base");
  const model = $<HTMLInputElement>("ai-model");
  const key = $<HTMLInputElement>("ai-key");
  const offered = $<HTMLSelectElement>("ai-models");
  let testing: AbortController | null = null;
  for (const element of document.querySelectorAll("[data-origin]")) element.textContent = location.origin;

  /** The provider picked in the list; null means "Other". A local one stays picked when its port is changed. */
  let picked: Preset | null = null;
  /** The server the key in the form was typed for ("" before there is one). */
  let keyOrigin = "";
  let keyDropped = false;

  const group = (label: string, wanted: Preset["mode"]) =>
    h("optgroup", { label }, ...PRESETS.filter((item) => item.mode === wanted).map((item) => h("option", { value: item.id }, item.label)));
  const nothingPicked = h("option", { value: "none", disabled: "", hidden: "" }, "Choose a provider");
  preset.replaceChildren(nothingPicked, group("Cloud, with your API key", "cloud"), group("On this device", "local"), h("option", { value: "" }, "Other (type its base URL)"));

  const mode = (): LlmMode => (checked("ai-mode")[0] ?? "none") as LlmMode;
  const setMode = (value: LlmMode) => {
    for (const radio of document.querySelectorAll<HTMLInputElement>('input[name="ai-mode"]')) radio.checked = radio.value === value;
  };
  const read = (): LlmSettings => ({ mode: mode(), baseUrl: base.value.trim(), model: model.value.trim(), apiKey: key.value.trim(), remember: $<HTMLInputElement>("ai-remember").checked });
  const originOf = (address: string): string => {
    try {
      return new URL(normalizeBaseUrl(address)).origin;
    } catch {
      return "";
    }
  };

  /** Every provider is always in the list. The rest of the form shows what the picked one needs. */
  const refresh = () => {
    const current = mode();
    if (!picked && current !== "none") $<HTMLDetailsElement>("ai-more").open = true; // "Other": the address is needed
    preset.value = current === "none" ? "none" : (picked?.id ?? "");
    $("ai-fields").hidden = current === "none";
    $("ai-filled-note").hidden = !picked?.model;
    $("ai-cloud-note").hidden = current !== "cloud";
    $("ai-key-label").textContent = current === "local" ? "API key (only if you started your server with one)" : "API key";
    $("ai-gemini-help").hidden = picked?.id !== "gemini";
    $("ai-claude-help").hidden = picked?.id !== "claude";
    $("ai-local-note").hidden = current !== "local";
    $("ai-local-help").hidden = current !== "local";
    for (const help of document.querySelectorAll<HTMLElement>("[data-help]")) help.hidden = help.dataset.help !== (picked?.id ?? "llamacpp");
  };
  const offer = (models: readonly string[]) => {
    offered.replaceChildren(...models.map((id) => h("option", { value: id }, id)));
    offered.value = model.value;
    $("ai-models-row").hidden = models.length < 2;
  };
  const forgetTest = () => {
    testing?.abort();
    $("ai-checks").replaceChildren();
    setStatus("ai-status", "");
    offer([]);
  };
  /** A key belongs to one server. Never carry it over to another one. */
  const keepKeyOnlyFor = (origin: string) => {
    keyDropped = keyOrigin !== "" && origin !== keyOrigin && key.value !== "";
    if (keyDropped) key.value = "";
    keyOrigin = origin;
  };
  const usePreset = (chosen: Preset | null) => {
    picked = chosen;
    keepKeyOnlyFor(chosen ? originOf(chosen.baseUrl) : "");
    keyDropped = false; // the empty key box of another provider needs no explaining
    base.value = chosen?.baseUrl ?? "";
    model.value = chosen?.model ?? "";
    // "Other" can be either kind. The address decides, once it is typed.
    if (chosen || mode() === "none") setMode(chosen?.mode ?? "cloud");
    forgetTest();
    refresh();
  };
  const fill = (value: LlmSettings) => {
    // Settings saved without an address (it used to be allowed) start from the first provider.
    const first = value.mode !== "none" && !value.baseUrl ? defaultPreset(value.mode) : null;
    base.value = first?.baseUrl ?? value.baseUrl;
    model.value = first?.model ?? value.model;
    key.value = value.apiKey;
    $<HTMLInputElement>("ai-remember").checked = value.remember;
    picked = presetFor(base.value);
    keyOrigin = originOf(base.value);
    keyDropped = false;
    setMode(value.mode === "none" ? "none" : (picked?.mode ?? value.mode));
    refresh();
  };
  const addressTyped = () => {
    const origin = originOf(base.value);
    forgetTest();
    if (!origin) return;
    keepKeyOnlyFor(origin);
    const local = isLoopback(origin);
    picked = presetFor(base.value) ?? (picked?.mode === "local" && local ? picked : null);
    setMode(local ? "local" : "cloud");
    refresh();
    if (keyDropped) setStatus("ai-status", KEY_DROPPED);
  };
  /** A plain sentence when the form cannot work yet, else null. */
  const problem = (draft: LlmSettings): string | null => {
    if (draft.mode === "none") return null;
    try {
      normalizeBaseUrl(draft.baseUrl);
    } catch (error) {
      $<HTMLDetailsElement>("ai-more").open = true;
      return (error as Error).message;
    }
    if (keyDropped && !draft.apiKey) {
      keyDropped = false; // said once: pressing again goes on without a key
      return KEY_DROPPED;
    }
    return presetFor(draft.baseUrl)?.mode === "cloud" && !draft.apiKey ? "Paste your API key first." : null;
  };

  for (const radio of document.querySelectorAll<HTMLInputElement>('input[name="ai-mode"]')) {
    radio.addEventListener("change", () => {
      const current = mode();
      if (current !== "none") return usePreset(defaultPreset(current));
      forgetTest();
      refresh();
    });
  }
  preset.addEventListener("change", () => {
    usePreset(PRESETS.find((item) => item.id === preset.value) ?? null);
    if (!preset.value) base.focus();
  });
  base.addEventListener("change", addressTyped);
  offered.addEventListener("change", () => (model.value = offered.value));
  $("open-ai").addEventListener("click", () => {
    $<HTMLDetailsElement>("ai-more").open = false;
    fill(settings);
    forgetTest();
    dialog.showModal();
  });

  $("ai-test").addEventListener("click", async () => {
    const draft = read();
    const wrong = draft.mode === "none" ? "Choose a provider first." : problem(draft);
    forgetTest();
    if (wrong) return setStatus("ai-status", wrong, true);
    const run = (testing = new AbortController());
    const started = Date.now();
    let progress = "";
    const show = () => setStatus("ai-status", `Testing… ${Math.round((Date.now() - started) / 1000)} s${progress ? `, ${progress}` : ""}`);
    const timer = setInterval(show, 1000);
    show();
    let passed = true;
    const llm = createProvider(draft, { signal: run.signal, onProgress: (text) => (progress = text) });
    const result = await llm.testConnection((step) => {
      if (run.signal.aborted) return;
      passed &&= step.ok;
      progress = "";
      $("ai-checks").append(h("li", { class: step.ok ? "ok" : "fail" }, `${step.name}: ${step.detail}`));
    });
    clearInterval(timer);
    if (run.signal.aborted) return;
    if (result.model) model.value = result.model;
    offer(result.models);
    setStatus("ai-status", passed ? "It works. Press Save to use it." : "Not working yet. The reason is below.", !passed);
  });

  $<HTMLFormElement>("ai-form").addEventListener("submit", (event) => {
    if ((event.submitter as HTMLButtonElement | null)?.value !== "save") return;
    const wrong = problem(read());
    if (!wrong) return;
    event.preventDefault();
    setStatus("ai-status", wrong, true);
  });
  $("ai-close").addEventListener("click", () => dialog.close("cancel"));
  dialog.addEventListener("click", (event) => event.target === dialog && dialog.close("cancel")); // beside the drawer
  dialog.addEventListener("close", () => {
    testing?.abort();
    if (dialog.returnValue !== "save") return;
    const draft = read();
    settings = draft.mode === "none" ? { ...DEFAULT_SETTINGS } : { ...draft, baseUrl: normalizeBaseUrl(draft.baseUrl) };
    try {
      saveSettings(settings);
    } catch {
      // Storage is blocked (some private windows): the settings still work until this page closes.
    }
    showAiState();
  });
  showAiState();
}

// ── Turnstile (only when the site owner configured it) ───────────────────────

interface TurnstileApi {
  render(element: HTMLElement, options: Record<string, unknown>): string;
  reset(widget: string): void;
}

function resetTurnstile(): void {
  const api = (window as unknown as { turnstile?: TurnstileApi }).turnstile;
  if (api && turnstileWidget) {
    turnstileToken = null;
    api.reset(turnstileWidget);
  }
}

async function setupTurnstile(): Promise<void> {
  try {
    const response = await fetch("/api/config");
    const config = (await response.json()) as { turnstileSiteKey: string | null };
    if (!config.turnstileSiteKey) return;
    const script = h("script", { src: "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit", async: "" });
    script.addEventListener("load", () => {
      const api = (window as unknown as { turnstile?: TurnstileApi }).turnstile;
      turnstileWidget = api?.render($("turnstile"), {
        sitekey: config.turnstileSiteKey,
        callback: (token: string) => (turnstileToken = token),
        "expired-callback": () => (turnstileToken = null),
      }) ?? null;
    });
    document.head.append(script);
  } catch {
    // No config endpoint (for example, the static preview): search still works where no bot check is required.
  }
}

wireResume();
wireProfile();
wireSearch();
wireRerank();
wireAiDialog();
wireSaved();
wireGoWithAi({
  hasAi: () => provider() !== null,
  openAiSettings: () => $("open-ai").click(),
  checkSearch: () => void searchBody(readProfile(), searchChoices(), 1),
  remember,
  open: (address) => location.assign(address),
});
restore();
// The other pages open the AI settings with "?ai". Taken out of the address, so that a reload does not open them again.
if (new URLSearchParams(location.search).has("ai")) {
  history.replaceState(null, "", location.pathname);
  $("open-ai").click();
}
void setupTurnstile();
