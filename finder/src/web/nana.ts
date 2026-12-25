/**
 * The bridge to Nana, the assistant that runs on the visitor's own computer. A website cannot fill in another
 * company's form, so Go with AI hands the best matches to Nana, which can. Everything here goes from this
 * browser to 127.0.0.1: the resume, the AI key and the applications never pass through this site's server.
 */
import { loopbackBlocked, loopbackOption, type LlmSettings } from "./llm";

export const NANA_API = "http://127.0.0.1:3000/api/runs";
export const NANA_SCREEN = "http://127.0.0.1:4200/";

export interface RunQuestion {
  id: string;
  text: string;
  kind: string;
  options: string[];
  required: boolean;
  sensitive: boolean;
  companyOnly: boolean;
  suggestion: string | null;
  reason: string;
}
export interface RunEmail {
  to: string;
  subject: string;
  body: string;
  status: "draft" | "sent" | "skipped";
  verified: boolean;
  evidence: string | null;
}
export interface SkillAnswer {
  skill: string;
  has: boolean;
  detail: string | null;
}
export interface RunJob {
  runId: string;
  position: number;
  title: string;
  company: string;
  url: string;
  state: "waiting" | "working" | "asking" | "prepared" | "skipped";
  reason: string | null;
  fitScore: number | null;
  applicationStatus: string | null;
  openQuestions: number;
  /** The resume against this posting, scored by Nana. `ask`: skills the job wants and the resume does not show. */
  ats: { before: number | null; score: number | null; missing: string[]; ask: string[] } | null;
  questions: RunQuestion[];
  email: RunEmail | null;
  emailNote: string | null;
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
    description: string; skills: string[]; wording: Record<string, string[]>; matchScore: number; postedAt: string | null;
  }[];
  limits: { jobs: number; tokens: number; minutes: number };
  /** The visitor's own Hunter.io key, to look up a hiring contact. Empty: Nana looks only in the posting. */
  hunterKey: string;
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

/** The newest run, to show again after a reload, and everything earlier runs have prepared. */
export const latestRun = async (): Promise<Run | null> => ((await call("/latest")).data as { run: Run | null }).run;
export const allApplications = async (): Promise<RunJob[]> => ((await call("/applications")).data as { jobs: RunJob[] }).jobs;

const jobPath = (job: Pick<RunJob, "runId" | "position">, what: string): string => `/${encodeURIComponent(job.runId)}/jobs/${job.position}/${what}`;

/** Sends something about one job. Answers with its run. A 409 here is a "no" with a reason, unlike when a run starts. */
export async function tellNana(job: RunJob, what: "skills" | "answers" | "submitted" | "email" | "email/sent", body?: unknown): Promise<Run> {
  const { status, data } = await call(jobPath(job, what), { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  if (status === 409) throw new Error((data as { message?: string } | null)?.message ?? "Nana could not do that now.");
  return data as Run;
}

/** Fetches a file from Nana and saves it like any download. */
export async function downloadFrom(job: RunJob, what: "resume" | "email/file", fallbackName: string): Promise<void> {
  const url = `${NANA_API}${jobPath(job, what)}`;
  let response: Response;
  try {
    response = await fetch(url, { ...loopbackOption(url), signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new NanaOffError(await loopbackBlocked());
  }
  if (!response.ok) throw new Error(((await response.json().catch(() => null)) as { message?: string } | null)?.message ?? `Nana answered ${response.status}.`);
  const address = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = address;
  link.download = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") ?? "")?.[1] ?? fallbackName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(address), 60_000);
}

/** True while something can still change without the visitor doing anything. */
export const stillMoving = (run: Run): boolean => run.status === "running" || run.jobs.some((job) => job.applicationStatus === "filling");

export async function toBase64(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let start = 0; start < bytes.length; start += 0x8000) binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  return btoa(binary);
}

/** One job's place in the run, in words. Never says "applied" unless the visitor told Nana so. */
export function jobState(job: RunJob): { text: string; tone: "wait" | "you" | "ok" | "off" } {
  if (job.state === "waiting") return { text: "Waiting", tone: "wait" };
  if (job.state === "working") return { text: "Refining your resume for this job", tone: "wait" };
  if (job.state === "asking") return { text: "Nana needs to know something before it goes on", tone: "you" };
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
