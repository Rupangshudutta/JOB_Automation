/**
 * Where a job is on its way from "found" to "applied", for the Worker and for Nana's screen.
 *
 * The Worker checks every move against this table, and the screen builds its lists from the same table. Each
 * state belongs to exactly one list, so a job can always be found somewhere.
 */
import { z } from "zod";
import type { StoredEmail, StoredForm, StoredKeywords, StoredResume } from "./profile-data";

export const STATES = {
  review: { label: "To review", list: "review", next: ["approved", "rejected"] },
  approved: { label: "Approved, waiting for Nana", list: "progress", next: ["questions", "tailoring", "applied", "rejected"] },
  questions: { label: "Nana has questions", list: "progress", next: ["approved", "tailoring", "applied", "rejected"] },
  // Back to "approved" when the page was closed halfway: Nana starts this step again.
  tailoring: { label: "Tailoring your resume", list: "progress", next: ["questions", "resume_ready", "approved", "applied", "rejected"] },
  resume_ready: { label: "Resume ready to check", list: "progress", next: ["ready_to_apply", "tailoring", "questions", "applied", "rejected"] },
  ready_to_apply: { label: "Ready to apply", list: "progress", next: ["filling", "resume_ready", "applied", "rejected"] },
  filling: { label: "Filling the form", list: "progress", next: ["needs_answers", "ready_to_submit", "ready_to_apply", "applied", "rejected"] },
  needs_answers: { label: "The form needs your answers", list: "progress", next: ["filling", "ready_to_apply", "applied", "rejected"] },
  ready_to_submit: { label: "Filled: you submit it", list: "progress", next: ["filling", "applied", "rejected"] },
  applied: { label: "Applied", list: "applied", next: ["interview", "closed"] },
  interview: { label: "Interview", list: "applied", next: ["closed", "applied"] },
  closed: { label: "Closed", list: "applied", next: ["applied", "interview"] },
  rejected: { label: "Rejected", list: "rejected", next: ["review"] },
} as const satisfies Record<string, { label: string; list: string; next: readonly string[] }>;

export type ApplicationState = keyof typeof STATES;
export const STATE_NAMES = Object.keys(STATES) as [ApplicationState, ...ApplicationState[]];

export const LISTS = [
  { id: "review", label: "To review" },
  { id: "progress", label: "In progress" },
  { id: "applied", label: "Applied" },
  { id: "rejected", label: "Rejected" },
] as const;
export type ListId = (typeof LISTS)[number]["id"];

export const canMove = (from: ApplicationState, to: ApplicationState): boolean => (STATES[from].next as readonly string[]).includes(to);

export const MoveSchema = z.object({
  /** What the screen showed. If the job has moved on since, nothing happens and the screen is told. */
  from: z.enum(STATE_NAMES),
  to: z.enum(STATE_NAMES),
});

/** Their terms do not allow showing jobs behind a sign-in (Adzuna) or using them to collect sign-ups (Remotive). Find jobs may show them. */
export const SOURCES_NOT_IN_NANA: readonly string[] = ["adzuna", "remotive"];

export const MAX_ADDED_AT_ONCE = 50;
const names = z.array(z.string().trim().min(1).max(60)).max(40);
/** Jobs to put in someone's list. Only ids and how well they fit: the Worker copies the posting itself. */
export const AddJobsSchema = z.object({
  jobs: z.array(z.object({ id: z.string().regex(/^[a-f0-9]{32}$/), score: z.number().int().min(0).max(100), matched: names, missing: names })).min(1).max(MAX_ADDED_AT_ONCE),
});
/** A corrected score for a job that is in a list already. */
export const FitSchema = AddJobsSchema.shape.jobs.element.omit({ id: true });
export type SavedFit = z.infer<typeof FitSchema>;
export type AddJobs = z.infer<typeof AddJobsSchema>;
export interface AddResult {
  added: number;
  /** Already in one of the lists, rejected ones included. */
  known: number;
}

export interface ApplicationSummary {
  id: string;
  state: ApplicationState;
  title: string;
  company: string;
  location: string | null;
  workMode: string;
  source: string;
  credit: { label: string; url: string };
  url: string;
  applyUrl: string;
  score: number;
  matched: string[];
  missing: string[];
  experienceMin: number | null;
  postedAt: number | null;
  addedAt: number;
  updatedAt: number;
  /** True once Nana has read what this job asks for. */
  read: boolean;
  /** True once Nana has looked for someone to write to. */
  emailChecked: boolean;
}
export interface ApplicationDetail extends ApplicationSummary {
  description: string;
  /** What the job asks for, or null when Nana has not read it yet. */
  asks: StoredKeywords | null;
  /** The resume for this job, or null when Nana has not made it yet. */
  resume: StoredResume | null;
  /** The employer's form as Nana last saw it, or null when it was never opened. */
  form: StoredForm | null;
  /** The email to a hiring contact, or null when Nana has not looked for one yet. */
  email: StoredEmail | null;
  history: { at: number; from: ApplicationState | null; to: ApplicationState }[];
}
