/**
 * The jobs from the last search on Find jobs, on their way to the review list in Nana. They wait in this browser, because
 * Find jobs needs no account: Nana puts them in the list of whoever signs in there, and then takes them out of here.
 */
import { AddJobsSchema, MAX_ADDED_AT_ONCE, type AddJobs } from "../core/applications";
import type { JobMatch } from "../core/types";

export const FOUND_KEY = "jobfinder.found";

/** Every job the person was shown, weak matches too: Nana sorts by score, and they decide. */
export function saveFound(matches: readonly JobMatch[]): void {
  const jobs = matches.slice(0, MAX_ADDED_AT_ONCE).map(({ job, score, matchedSkills, missingSkills }) => ({
    id: job.id, score, matched: matchedSkills.slice(0, 40), missing: missingSkills.slice(0, 40),
  }));
  if (!jobs.length) return;
  try {
    localStorage.setItem(FOUND_KEY, JSON.stringify({ jobs }));
  } catch {
    // The search itself still works. Refresh in Nana finds the good matches without this.
  }
}

/** Null when nothing waits, or when it cannot be read. */
export function loadFound(): AddJobs | null {
  try {
    return AddJobsSchema.safeParse(JSON.parse(localStorage.getItem(FOUND_KEY) ?? "null")).data ?? null;
  } catch {
    return null;
  }
}

export function clearFound(): void {
  localStorage.removeItem(FOUND_KEY);
}
