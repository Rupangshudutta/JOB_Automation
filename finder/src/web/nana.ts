/**
 * The bridge to Nana, the assistant that runs on the visitor's own computer. A website cannot fill in another
 * company's form, so Go with AI hands the best matches to Nana, which can. Everything here goes from this
 * browser to 127.0.0.1: the resume, the AI key and the applications never pass through this site's server.
 */
import { loopbackBlocked, loopbackOption, type LlmSettings } from "./llm";

export const NANA_API = "http://127.0.0.1:3000/api/runs";
export const NANA_SCREEN = "http://127.0.0.1:4200/";

export interface RunJob {
  position: number;
  title: string;
  company: string;
  url: string;
  state: "waiting" | "working" | "prepared" | "skipped";
  reason: string | null;
  fitScore: number | null;
  applicationStatus: string | null;
  openQuestions: number;
}
export interface Run {
  id: string;
  status: "running" | "done" | "stopped" | "failed";
  message: string | null;
  applicant: { name: string; email: string | null; phone: string | null; tailored: boolean } | null;
  limits: { jobs: number; tokens: number; deadlineAt: string };
  tokensUsed: number;
  tokensEstimated: boolean;
  jobs: RunJob[];
}

export interface RunRequest {
  resume: { name: string; text: string; pdfBase64?: string };
  profile: { headline: string | null; targetRoles: string[]; skills: string[]; totalYears: number | null };
  jobs: {
    title: string; company: string; url: string; applyUrl: string; location: string | null; source: string;
    description: string; skills: string[]; postedAt: string | null;
  }[];
  limits: { jobs: number; tokens: number; minutes: number };
  llm: { provider: "openai" | "claude"; baseUrl: string; model: string; apiKey: LlmSettings["apiKey"]; contextTokens: number | null };
}

/** Nothing useful answered at Nana's address. `blocked` means the browser stopped the call, not Nana. */
export class NanaOffError extends Error {
  constructor(readonly blocked: boolean) {
    super(
      blocked
        ? "Your browser is blocking this site from reaching this computer. Click the icon left of the site's address, allow local network (or loopback) access, and reload."
        : "Nana did not answer on this computer.",
    );
  }
}

async function call(path: string, init: RequestInit = {}): Promise<{ status: number; data: unknown }> {
  const url = `${NANA_API}${path}`;
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      ...loopbackOption(url),
      ...(init.body ? { headers: { "Content-Type": "application/json" } } : {}),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new NanaOffError(await loopbackBlocked());
  }
  const data = (await response.json().catch(() => null)) as { message?: unknown; issues?: { path: string; message: string }[] } | null;
  if (response.ok || response.status === 409) return { status: response.status, data };
  const issue = data?.issues?.[0];
  throw new Error(issue ? `Nana refused this: ${issue.path} ${issue.message}.` : typeof data?.message === "string" ? data.message : `Nana answered ${response.status}.`);
}

/** Resolves when Nana is there. An older Nana does not let websites in, so it looks the same as none at all. */
export async function nanaReady(): Promise<void> {
  const { data } = await call("/ready");
  if ((data as { app?: string } | null)?.app !== "nana") throw new Error("Something other than Nana answered at 127.0.0.1:3000. Close that program, then run start-nana.bat.");
}

/** Starts a run. When one is already working, returns that one instead, so two presses never cost twice. */
export async function startRun(request: RunRequest): Promise<{ run: Run; alreadyRunning: boolean }> {
  const { status, data } = await call("", { method: "POST", body: JSON.stringify(request) });
  if (status !== 409) return { run: data as Run, alreadyRunning: false };
  const id = (data as { runId?: string | null } | null)?.runId;
  if (!id) throw new Error("Nana was just finishing another run. Press Go with AI again.");
  return { run: await readRun(id), alreadyRunning: true };
}

export const readRun = async (id: string): Promise<Run> => (await call(`/${encodeURIComponent(id)}`)).data as Run;
export const stopRun = async (id: string): Promise<Run> => (await call(`/${encodeURIComponent(id)}/stop`, { method: "POST" })).data as Run;

/** True while something can still change without the visitor doing anything. */
export const stillMoving = (run: Run): boolean => run.status === "running" || (run.status !== "stopped" && run.jobs.some((job) => job.applicationStatus === "filling"));

export async function toBase64(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let start = 0; start < bytes.length; start += 0x8000) binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  return btoa(binary);
}

/** One job's place in the run, in words. Never says "applied" unless the visitor told Nana so. */
export function jobState(job: RunJob): { text: string; tone: "wait" | "you" | "ok" | "off" } {
  if (job.state === "waiting") return { text: "Waiting", tone: "wait" };
  if (job.state === "working") return { text: "Checking the fit and preparing your resume", tone: "wait" };
  if (job.state === "skipped") return { text: "Skipped", tone: "off" };
  switch (job.applicationStatus) {
    case "filling":
      return { text: "Filling the form", tone: "wait" };
    case "needs_input":
      return { text: job.openQuestions === 1 ? "1 question needs your answer" : `${job.openQuestions} questions need your answers`, tone: "you" };
    case "ready_to_submit":
      return { text: "Form filled. Check it in Nana's browser window, then press Submit there", tone: "you" };
    case "manual_required":
      return { text: "Resume ready. Nana cannot fill this form, so apply yourself", tone: "you" };
    case "submitted":
    case "interviewing":
    case "closed":
      return { text: "You marked this as submitted", tone: "ok" };
    default:
      return { text: "Prepared", tone: "you" };
  }
}
