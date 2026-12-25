/**
 * The page's behaviour. Plain TypeScript, no framework: four steps (resume,
 * profile, search, results) plus the AI settings dialog.
 *
 * Safety rule for this file: text from resumes, job sources or an LLM is only
 * ever set with textContent (never innerHTML), and links are allowed only when
 * they are http(s), so a hostile job posting cannot run script on this page.
 */
import { extractProfile, seniorityFromYears } from "../core/profile";
import type { CandidateProfile, JobMatch, LlmFit, SearchResponse, SourceStatus } from "../core/types";
import { NEAR_WORK, SAME_WORK } from "../core/work";
import { profileWithLlm, rerankWithLlm } from "./ai";
import { clearLimits, wireGoWithAi } from "./auto";
import { extractText } from "./extract";
import {
  clearSettings, DEFAULT_SETTINGS, defaultPreset, isLoopback, loadSettings, normalizeBaseUrl, presetFor, PRESETS, saveSettings,
  type ClientOptions, type LlmMode, type LlmProvider, type LlmSettings, type Preset,
} from "./llm";
import { createProvider } from "./provider";
import { clearSaved, loadSaved, save, type SavedState } from "./saved";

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

const splitList = (text: string): string[] => [...new Set(text.split(/[,\n]/).map((part) => part.trim()).filter(Boolean))];

// ── state ────────────────────────────────────────────────────────────────────

let resumeText = "";
let resumeName = "";
/** The PDF itself, only while this page is open: Nana can attach it to a form when no tailored one is made. */
let resumePdf: Blob | null = null;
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

async function useResume(text: string, source: string, pdf: Blob | null = null): Promise<void> {
  resumeText = text;
  resumePdf = pdf;
  resumeName = source;
  profile = extractProfile(text);
  showProfile(profile);
  setStatus("resume-status", `Read ${text.length.toLocaleString()} characters from ${source}. Check your profile below.`);
  showSteps();
  remember();
}

function showSteps(): void {
  $("profile-card").hidden = false;
  $("search-card").hidden = false;
  $("ai-profile").hidden = !provider();
}

async function onFile(file: File | undefined): Promise<void> {
  if (!file) return;
  setStatus("resume-status", `Reading ${file.name}…`);
  try {
    await useResume(await extractText(file), file.name, /\.pdf$/i.test(file.name) || file.type === "application/pdf" ? file : null);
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

/** The profile as the user edited it. Evidence lines are kept for skills that are still listed. */
function readProfile(): CandidateProfile {
  const yearsText = $<HTMLInputElement>("p-years").value.trim();
  const years = yearsText === "" ? null : Math.min(50, Math.max(0, Number(yearsText)));
  const evidence = new Map((profile?.skills ?? []).map((skill) => [skill.name.toLowerCase(), skill.evidence]));
  const headline = $<HTMLInputElement>("p-headline").value.trim() || null;
  const roles = splitList($<HTMLInputElement>("p-roles").value).slice(0, 8);
  return {
    headline,
    targetRoles: roles.length ? roles : headline ? [headline] : [],
    skills: splitList($<HTMLTextAreaElement>("p-skills").value)
      .slice(0, 80)
      .map((name) => ({ name: name.slice(0, 60), evidence: evidence.get(name.toLowerCase()) ?? "" })),
    totalYears: years !== null && Number.isFinite(years) ? years : null,
    seniority: seniorityFromYears(years !== null && Number.isFinite(years) ? years : null),
    homeCountry: profile?.homeCountry ?? null,
  };
}

function wireProfile(): void {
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

/** Saves the resume text, the profile form as typed and the search choices in this browser. */
function remember(): void {
  if (!profile) return;
  const saved = save({
    version: 1,
    resume: { name: resumeName, text: resumeText },
    draft: profile,
    fields: { headline: field("headline").value, years: field("years").value, roles: field("roles").value, skills: field("skills").value },
    search: {
      mode: (checked("mode")[0] ?? "auto") as SavedState["search"]["mode"],
      text: $<HTMLInputElement>("s-text").value,
      where: checked("where") as SavedState["search"]["where"],
      how: checked("how") as SavedState["search"]["how"],
      unclear: $<HTMLInputElement>("s-unclear").checked,
      days: $<HTMLSelectElement>("s-days").value,
    },
  });
  $("saved-row").hidden = !saved;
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
  setStatus("resume-status", `Using ${saved.resume.name} from your last visit. Choose another file to replace it.`);
  $("saved-row").hidden = false;
}

function wireSaved(): void {
  for (const card of ["profile-card", "search-card"]) {
    $(card).addEventListener("input", remember);
    $(card).addEventListener("change", remember);
  }
  $("clear-saved").addEventListener("click", () => {
    if (!confirm("Clear your resume, profile, search choices and AI settings (API key included) from this browser?")) return;
    clearSaved();
    clearSettings();
    clearLimits();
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
}

/** Returns the matches, or null when it could not search (the reason is then on the page). */
async function runSearch(): Promise<JobMatch[] | null> {
  profile = readProfile();
  const mode = (checked("mode")[0] ?? "auto") as "auto" | "role" | "headline";
  const text = $<HTMLInputElement>("s-text").value.trim();
  if (mode !== "auto" && !text) return cannotSearch("Type a role or headline, or choose 'My profile'.");
  if (mode === "auto" && profile.targetRoles.length === 0 && profile.skills.length === 0) {
    return cannotSearch("Add at least one role or skill to your profile first.");
  }
  const days = $<HTMLSelectElement>("s-days").value;
  const body = {
    profile,
    mode,
    ...(mode === "auto" ? {} : { text }),
    where: checked("where"),
    how: checked("how"),
    includeUnclear: $<HTMLInputElement>("s-unclear").checked,
    ...(days ? { postedWithinDays: Number(days) } : {}),
    limit: 30,
  };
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
    llmFits = new Map();
    renderResults();
    renderSources(data.sources);
    renderElsewhere(mode === "auto" ? (profile.targetRoles[0] ?? profile.headline ?? "") : text);
    setStatus("search-status", data.matches.length ? `${data.matches.length} matches from ${data.candidates} candidates.${data.repeats ? ` ${data.repeats} repeated listings were left out.` : ""}` : "No matches yet. Try ticking more boxes or 'Include unclear'.");
    $("results-card").hidden = false;
    $("ai-rank").hidden = !provider() || data.matches.length === 0;
    return data.matches;
  } catch (error) {
    return cannotSearch((error as Error).message);
  } finally {
    button.disabled = false;
    resetTurnstile();
  }
}

function cannotSearch(reason: string): null {
  setStatus("search-status", reason, true);
  return null;
}

// ── results ──────────────────────────────────────────────────────────────────

function chipList(names: string[], kind: "have" | "miss"): HTMLElement | null {
  if (names.length === 0) return null;
  return h("ul", { class: "chips", "aria-label": kind === "have" ? "Skills you have" : "Skills you may lack" }, ...names.slice(0, 12).map((name) => h("li", { class: `chip ${kind}` }, name)));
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
    // Set width through the CSSOM, not a style attribute, so the strict Content Security Policy allows it.
    const fill = h("span");
    fill.style.width = `${Math.max(2, Math.min(100, score))}%`;
    const bar = h("div", { class: "bar", role: "img", "aria-label": `Match ${score} out of 100` }, fill);
    list.append(
      h(
        "li",
        { class: "job" },
        h("div", { class: "job-head" }, h("div", {}, h("h3", {}, match.job.title), h("p", { class: "meta" }, `${match.job.company} · ${match.scopeReason} · ${posted}`)), h("div", { class: "score", title: fit ? "AI score" : breakdown }, String(score))),
        bar,
        h("p", { class: "muted small" }, fit ? "Scored by your AI model." : breakdown),
        reasons,
        match.alsoIn?.length ? h("p", { class: "muted small" }, `Also listed in: ${match.alsoIn.join(", ")}`) : null,
        chipList(match.matchedSkills, "have"),
        chipList(fit?.missing.length ? fit.missing : match.missingSkills, "miss"),
        h("p", { class: "small" }, match.job.excerpt),
        h(
          "div",
          { class: "actions" },
          apply ? h("a", { class: "apply", href: apply, target: "_blank", rel: "noopener noreferrer nofollow" }, "Apply on the original site") : null,
          credit
            ? h("a", { class: `credit${match.job.source === "adzuna" ? " adzuna" : ""}`, href: credit, target: "_blank", rel: "noopener noreferrer nofollow" }, match.job.sourceCredit.label)
            : null,
        ),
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
wireGoWithAi(
  {
    settings: () => settings,
    provider,
    openAiSettings: () => $("open-ai").click(),
    resume: () => ({ name: resumeName, text: resumeText, pdf: resumePdf }),
    profile: readProfile,
    search: runSearch,
  },
  h as Parameters<typeof wireGoWithAi>[1],
  safeHref,
);
restore();
void setupTurnstile();
