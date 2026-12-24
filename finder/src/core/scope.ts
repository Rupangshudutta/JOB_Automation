/**
 * The checkbox rule, in one place. Two groups:
 *   Where: India, International      How: Remote / WFH, Hybrid, Office
 * A job shows when it matches at least one ticked Where box AND at least one
 * ticked How box. An empty group means "any". Jobs whose place or work mode the
 * source does not state show only when "Include unclear" is ticked.
 *
 * The Worker turns the same rule into SQL (worker/search.ts); this pure version
 * is what the tests and the interactive guide use, so both stay in step.
 */
import type { HowOption, JobRecord, WhereOption } from "./types";

export interface ScopeChoice {
  where: readonly WhereOption[];
  how: readonly HowOption[];
  includeUnclear: boolean;
}

type ScopeFacts = Pick<JobRecord, "workMode" | "inIndia" | "international">;

export function whereMatches(job: ScopeFacts, choice: ScopeChoice): boolean {
  const placeKnown = job.inIndia || job.international;
  if (!placeKnown) return choice.includeUnclear;
  if (choice.where.length === 0) return true;
  return (choice.where.includes("india") && job.inIndia) || (choice.where.includes("international") && job.international);
}

export function howMatches(job: ScopeFacts, choice: ScopeChoice): boolean {
  if (job.workMode === "unknown") return choice.includeUnclear;
  if (choice.how.length === 0) return true;
  return choice.how.includes(job.workMode);
}

export function matchesScope(job: ScopeFacts, choice: ScopeChoice): boolean {
  return whereMatches(job, choice) && howMatches(job, choice);
}
