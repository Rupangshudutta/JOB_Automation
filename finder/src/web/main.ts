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
import { profileWithLlm, rerankWithLlm } from "./ai";
import { extractText } from "./extract";
import { DEFAULT_SETTINGS, loadSettings, OpenAiCompatibleProvider, PRESETS, saveSettings, type LlmMode, type LlmSettings } from "./llm";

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
let profile: CandidateProfile | null = null;
let lastMatches: JobMatch[] = [];
let llmFits = new Map<string, LlmFit>();
let settings: LlmSettings = loadSettings();
let turnstileToken: string | null = null;
let turnstileWidget: string | null = null;

function provider(): OpenAiCompatibleProvider | null {
  return settings.mode !== "none" && settings.baseUrl && settings.model ? new OpenAiCompatibleProvider(settings) : null;
}

// ── step 1: resume ───────────────────────────────────────────────────────────

async function useResume(text: string, source: string): Promise<void> {
  resumeText = text;
  profile = extractProfile(text);
  showProfile(profile);
  setStatus("resume-status", `Read ${text.length.toLocaleString()} characters from ${source}. Check your profile below.`);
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
  $("ai-profile").addEventListener("click", async () => {
    const llm = provider();
    if (!llm || !resumeText) return;
    const button = $<HTMLButtonElement>("ai-profile");
    button.disabled = true;
    setStatus("profile-status", "Asking your model to read the resume…");
    try {
      const fromLlm = await profileWithLlm(llm, resumeText);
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
      setStatus("profile-status", "Added what your model found. Please check it.");
    } catch (error) {
      setStatus("profile-status", `AI could not read the resume: ${(error as Error).message} The rule-based profile is still there.`, true);
    } finally {
      button.disabled = false;
    }
  });
}

// ── step 3: search ───────────────────────────────────────────────────────────

const checked = (name: string): string[] =>
  [...document.querySelectorAll<HTMLInputElement>(`input[name="${name}"]:checked`)].map((input) => input.value);

function wireSearch(): void {
  for (const radio of document.querySelectorAll<HTMLInputElement>('input[name="mode"]')) {
    radio.addEventListener("change", () => {
      const mode = checked("mode")[0];
      const text = $<HTMLInputElement>("s-text");
      text.hidden = mode === "auto";
      text.placeholder = mode === "headline" ? "For example: Full-stack TypeScript, Angular and Node.js" : "For example: Salesforce CPQ Developer";
    });
  }
  $("search").addEventListener("click", () => void runSearch());
}

async function runSearch(): Promise<void> {
  profile = readProfile();
  const mode = (checked("mode")[0] ?? "auto") as "auto" | "role" | "headline";
  const text = $<HTMLInputElement>("s-text").value.trim();
  if (mode !== "auto" && !text) return setStatus("search-status", "Type a role or headline, or choose 'My profile'.", true);
  if (mode === "auto" && profile.targetRoles.length === 0 && profile.skills.length === 0) {
    return setStatus("search-status", "Add at least one role or skill to your profile first.", true);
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
    setStatus("search-status", data.matches.length ? `${data.matches.length} matches from ${data.candidates} candidates.` : "No matches yet. Try ticking more boxes or 'Include unclear'.");
    $("results-card").hidden = false;
    $("ai-rank").hidden = !provider() || data.matches.length === 0;
  } catch (error) {
    setStatus("search-status", (error as Error).message, true);
  } finally {
    button.disabled = false;
    resetTurnstile();
  }
}

// ── results ──────────────────────────────────────────────────────────────────

function chipList(names: string[], kind: "have" | "miss"): HTMLElement | null {
  if (names.length === 0) return null;
  return h("ul", { class: "chips", "aria-label": kind === "have" ? "Skills you have" : "Skills you may lack" }, ...names.slice(0, 12).map((name) => h("li", { class: `chip ${kind}` }, name)));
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
    const breakdown = `Skills ${Math.round(match.breakdown.skills * 100)}%, title ${Math.round(match.breakdown.title * 100)}%, seniority ${Math.round(match.breakdown.seniority * 100)}%, recency ${Math.round(match.breakdown.recency * 100)}%`;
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
  $("ai-rank").addEventListener("click", async () => {
    const llm = provider();
    if (!llm || !profile) return;
    const button = $<HTMLButtonElement>("ai-rank");
    button.disabled = true;
    const top = [...lastMatches].sort((a, b) => b.score - a.score).slice(0, 30);
    try {
      llmFits = await rerankWithLlm(llm, profile, top, (done, total) => setStatus("rank-status", `Your model has scored ${done} of ${total}…`));
      renderResults();
      setStatus("rank-status", `Re-ranked ${llmFits.size} jobs with your model. The rest keep their code score.`);
    } catch (error) {
      setStatus("rank-status", `AI ranking unavailable: ${(error as Error).message} Showing the code score.`, true);
    } finally {
      button.disabled = false;
    }
  });
}

// ── AI settings dialog ───────────────────────────────────────────────────────

function aiLabel(): string {
  if (settings.mode === "none" || !settings.baseUrl) return "off";
  return settings.mode === "local" ? `local (${settings.model})` : `your key (${settings.model})`;
}

function wireAiDialog(): void {
  const dialog = $<HTMLDialogElement>("ai-dialog");
  const preset = $<HTMLSelectElement>("ai-preset");
  preset.append(h("option", { value: "" }, "Choose…"), ...PRESETS.map((item, index) => h("option", { value: String(index) }, item.label)));
  const origin = location.origin;
  $("origin-1").textContent = origin;

  const fill = (value: LlmSettings) => {
    for (const radio of document.querySelectorAll<HTMLInputElement>('input[name="ai-mode"]')) radio.checked = radio.value === value.mode;
    $<HTMLInputElement>("ai-base").value = value.baseUrl;
    $<HTMLInputElement>("ai-model").value = value.model;
    $<HTMLInputElement>("ai-key").value = value.apiKey;
    $<HTMLInputElement>("ai-remember").checked = value.remember;
    refresh();
  };
  const read = (): LlmSettings => ({
    mode: (checked("ai-mode")[0] ?? "none") as LlmMode,
    baseUrl: $<HTMLInputElement>("ai-base").value.trim(),
    model: $<HTMLInputElement>("ai-model").value.trim(),
    apiKey: $<HTMLInputElement>("ai-key").value.trim(),
    remember: $<HTMLInputElement>("ai-remember").checked,
  });
  const refresh = () => {
    const mode = checked("ai-mode")[0] ?? "none";
    $("ai-fields").hidden = mode === "none";
    $("ai-local-help").hidden = mode !== "local";
    $("ai-key-row").hidden = mode === "local";
  };

  for (const radio of document.querySelectorAll<HTMLInputElement>('input[name="ai-mode"]')) radio.addEventListener("change", refresh);
  preset.addEventListener("change", () => {
    const chosen = PRESETS[Number(preset.value)];
    if (!chosen) return;
    fill({ ...read(), mode: chosen.mode, baseUrl: chosen.baseUrl, model: chosen.model });
  });
  $("open-ai").addEventListener("click", () => {
    fill(settings);
    $("ai-checks").replaceChildren();
    dialog.showModal();
  });
  $("ai-test").addEventListener("click", async () => {
    const draft = read();
    const list = $("ai-checks");
    if (draft.mode === "none") return list.replaceChildren(h("li", {}, "Choose a model first."));
    list.replaceChildren(h("li", {}, "Testing…"));
    const steps = await new OpenAiCompatibleProvider(draft).testConnection();
    list.replaceChildren(...steps.map((step) => h("li", { class: step.ok ? "ok" : "fail" }, `${step.name}: ${step.detail}`)));
  });
  dialog.addEventListener("close", () => {
    if (dialog.returnValue !== "save") return;
    const draft = read();
    settings = draft.mode === "none" ? { ...DEFAULT_SETTINGS } : draft;
    saveSettings(settings);
    $("ai-label").textContent = aiLabel();
    $("ai-profile").hidden = !provider() || !resumeText;
    $("ai-rank").hidden = !provider() || lastMatches.length === 0;
  });
  $("ai-label").textContent = aiLabel();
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
void setupTurnstile();
