/**
 * How many AI tokens Nana may use in one run, and how many it has used. A run starts with Go with AI, or when the
 * person gives Nana a new limit. Kept in this browser, because both pages (Find jobs and Nana) need it.
 */
import { z } from "zod";

const KEY = "jobfinder.run";
export const DEFAULT_LIMIT = 150_000;
export const LEAST_LIMIT = 10_000;
export const MOST_LIMIT = 5_000_000;

const RunSchema = z.object({
  limit: z.number().int().min(LEAST_LIMIT).max(MOST_LIMIT),
  spent: z.number().min(0),
});
export type Run = z.infer<typeof RunSchema>;

export const isLimit = (value: number): boolean => RunSchema.shape.limit.safeParse(value).success;

export function loadRun(): Run {
  try {
    const run = RunSchema.safeParse(JSON.parse(localStorage.getItem(KEY) ?? "null")).data;
    if (run) return run;
  } catch {
    // Unreadable or blocked storage: start with the usual limit.
  }
  return { limit: DEFAULT_LIMIT, spent: 0 };
}

export function saveRun(run: Run): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(run));
  } catch {
    // It still counts for as long as the page is open.
  }
}

export function clearRun(): void {
  localStorage.removeItem(KEY);
  // Written by Go with AI when Nana still ran on the visitor's computer.
  localStorage.removeItem("jobfinder.limits");
  localStorage.removeItem("jobfinder.nana");
  sessionStorage.removeItem("jobfinder.hunter");
}
