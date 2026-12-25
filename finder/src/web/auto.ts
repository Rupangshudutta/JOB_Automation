/** The Go with AI button: search, hand the best matches to Nana, and show what becomes of each one. */
import { z } from "zod";
import type { CandidateProfile, JobMatch, JobRecord } from "../core/types";
import { isClaude, type LlmProvider, type LlmSettings } from "./llm";
import { jobState, NANA_SCREEN, NanaOffError, nanaReady, readRun, startRun, stillMoving, stopRun, toBase64, type Run, type RunRequest } from "./nana";

/** More than the job limit on purpose: poor fits are skipped and the next match takes their place. */
const MAX_MATCHES = 30;
const POLL_MS = 3_000;
const LIMITS_KEY = "jobfinder.limits";

const LimitsSchema = z.object({
  jobs: z.number().int().min(1).max(20),
  tokens: z.number().int().min(1000).max(5_000_000),
  minutes: z.number().int().min(5).max(600),
});
const FIELDS = { jobs: "auto-jobs", tokens: "auto-tokens", minutes: "auto-minutes" } as const;

/** What the button needs from the rest of the page. */
export interface AutoPage {
  settings(): LlmSettings;
  provider(): LlmProvider | null;
  openAiSettings(): void;
  resume(): { name: string; text: string; pdf: Blob | null };
  profile(): CandidateProfile;
  /** Runs Find jobs. Null when it could not search; the page has then said why. */
  search(): Promise<JobMatch[] | null>;
}

export const clearLimits = (): void => localStorage.removeItem(LIMITS_KEY);

type Make = (tag: string, props?: Record<string, string>, ...children: (Node | string | null)[]) => HTMLElement;

export function wireGoWithAi(page: AutoPage, h: Make, safeHref: (url: string) => string | null): void {
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const button = $<HTMLButtonElement>("go-ai");
  const stop = $<HTMLButtonElement>("auto-stop");
  let current: Run | null = null;
  let watching = 0;

  const say = (text: string, error = false) => {
    $("auto-status").textContent = text;
    $("auto-status").classList.toggle("error", error);
  };

  const readLimits = () => LimitsSchema.safeParse(Object.fromEntries(Object.entries(FIELDS).map(([name, id]) => [name, $<HTMLInputElement>(id).valueAsNumber])));
  try {
    const kept = LimitsSchema.safeParse(JSON.parse(localStorage.getItem(LIMITS_KEY) ?? "null")).data;
    if (kept) for (const [name, id] of Object.entries(FIELDS)) $<HTMLInputElement>(id).value = String(kept[name as keyof typeof FIELDS]);
  } catch {
    // Unreadable or blocked storage: the limits in the page stay.
  }
  $("auto-limits").addEventListener("change", () => {
    const limits = readLimits().data;
    try {
      if (limits) localStorage.setItem(LIMITS_KEY, JSON.stringify(limits));
    } catch {
      // They still count for this visit.
    }
  });

  const render = (run: Run) => {
    current = run;
    $("auto-card").hidden = false;
    const spent = `${run.tokensEstimated ? "about " : ""}${run.tokensUsed.toLocaleString("en")} of ${run.limits.tokens.toLocaleString("en")} AI tokens used`;
    const prepared = run.jobs.filter((job) => job.state === "prepared").length;
    const heading = { running: "Working", done: stillMoving(run) ? "Filling the last forms" : "Finished", stopped: "Stopped", failed: "Could not go on" }[run.status];
    say(`${heading}. ${run.message ? `${run.message} ` : ""}${prepared} of at most ${run.limits.jobs} applications prepared, ${spent}.`, run.status === "failed");
    const who = run.applicant;
    $("auto-applicant").textContent = who
      ? `Forms are filled as ${[who.name, who.email, who.phone].filter(Boolean).join(", ")}. If that is wrong, press Stop and fix your resume.`
      : "";
    $("auto-jobs-list").replaceChildren(
      ...run.jobs.map((job) => {
        const state = jobState(job);
        const link = safeHref(job.url);
        return h(
          "li",
          { class: `run-job ${state.tone}` },
          h("strong", {}, link ? h("a", { href: link, target: "_blank", rel: "noopener noreferrer nofollow" }, job.title) : job.title),
          ` ${job.company}${job.fitScore === null ? "" : `, fit ${job.fitScore}`}`,
          h("span", { class: "run-state" }, state.text),
          job.reason && job.state !== "working" ? h("span", { class: "muted small" }, job.reason) : null,
        );
      }),
    );
    stop.hidden = !stillMoving(run);
    $("auto-nana").hidden = !run.jobs.some((job) => jobState(job).tone === "you");
  };

  /** Polls until nothing more happens on its own. A newer run makes an older watch end by itself. */
  const watch = async (first: Run) => {
    const mine = ++watching;
    render(first);
    let misses = 0;
    let run = first;
    while (stillMoving(run) && mine === watching) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      if (mine !== watching) return;
      try {
        run = await readRun(run.id);
        misses = 0;
        render(run);
      } catch {
        // One missed answer is nothing: the laptop may have slept. Say so only when it goes on.
        if (++misses === 5) say("Nana has stopped answering. Check that its windows are still open; this page goes on by itself when it is back.", true);
      }
    }
  };

  const request = async (matches: JobMatch[], llm: LlmProvider): Promise<RunRequest> => {
    const limits = readLimits();
    if (!limits.success) throw new Error("Check the limits: 1 to 20 jobs, at least 1,000 tokens, and 5 to 600 minutes.");
    say("Asking your AI which model it has…");
    const model = await llm.resolveModel();
    const contextTokens = await llm.contextTokens();
    say("Collecting the full job descriptions…");
    const jobs = await inBatches(matches.slice(0, MAX_MATCHES), 6, async (match) => {
      const response = await fetch(`/api/jobs/${match.job.id}`);
      if (!response.ok) return null; // closed since the search
      const job = (await response.json()) as JobRecord;
      return {
        title: job.title, company: job.company, url: job.url, applyUrl: job.applyUrl, location: job.location, source: job.source,
        description: job.description, skills: [...match.matchedSkills, ...match.missingSkills], postedAt: job.postedAt === null ? null : new Date(job.postedAt).toISOString(),
      };
    });
    const open = jobs.filter((job) => job !== null);
    if (!open.length) throw new Error("None of these jobs is open any more. Search again.");
    const { name, text, pdf } = page.resume();
    const profile = page.profile();
    const settings = page.settings();
    return {
      resume: { name, text, ...(pdf ? { pdfBase64: await toBase64(pdf) } : {}) },
      profile: { headline: profile.headline, targetRoles: profile.targetRoles, skills: profile.skills.map((skill) => skill.name), totalYears: profile.totalYears },
      jobs: open,
      limits: limits.data,
      llm: { provider: isClaude(settings.baseUrl) ? "claude" : "openai", baseUrl: settings.baseUrl, model, apiKey: settings.apiKey, contextTokens },
    };
  };

  button.addEventListener("click", async () => {
    $("auto-card").hidden = false;
    $("nana-help").hidden = true;
    const llm = page.provider();
    if (!llm) {
      say("Choose the AI that Nana should use, press Save, then press Go with AI again.", true);
      return page.openAiSettings();
    }
    button.disabled = true;
    try {
      say("Looking for Nana on this computer…");
      await nanaReady(); // before searching, so nothing is spent when it is off
      say("Searching for jobs…");
      const matches = await page.search();
      if (!matches) return say("The search did not work. The reason is next to Find jobs.", true);
      if (!matches.length) return say("There are no matching jobs to apply to. Try ticking more boxes.", true);
      const { run, alreadyRunning } = await startRun(await request(matches, llm));
      void watch(run);
      if (alreadyRunning) say("Nana is still working on your earlier run, so no new one was started. This is that run.");
    } catch (error) {
      $("nana-help").hidden = !(error instanceof NanaOffError && !error.blocked);
      say((error as Error).message, true);
    } finally {
      button.disabled = false;
    }
  });

  stop.addEventListener("click", async () => {
    if (!current) return;
    stop.disabled = true;
    try {
      const run = await stopRun(current.id);
      watching++; // the poll must not draw an older answer over this one
      render(run);
    } catch (error) {
      say(`Nana could not be stopped from here: ${(error as Error).message} Run stop-nana.bat to stop it.`, true);
    } finally {
      stop.disabled = false;
    }
  });

  $<HTMLAnchorElement>("auto-nana").href = NANA_SCREEN;
}

async function inBatches<T, R>(items: readonly T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let start = 0; start < items.length; start += size) results.push(...(await Promise.all(items.slice(start, start + size).map(work))));
  return results;
}
