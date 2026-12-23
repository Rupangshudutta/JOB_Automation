/**
 * Pure scheduling math, kept apart from the database so it is easy to test.
 *
 * Time is cut into fixed windows of `everyMinutes`, counted from 1970-01-01 UTC. A task's
 * idempotency key names its window, so however often the scheduler ticks (or however many
 * API processes run), each window can enqueue a given task at most once.
 */
export function windowStart(everyMinutes: number, now: Date): Date {
  const windowMs = everyMinutes * 60_000;
  return new Date(Math.floor(now.getTime() / windowMs) * windowMs);
}

/** e.g. "discover.remoteok:2026-11-06T10:00:00.000Z" or "discover.ats:<company id>:2026-11-06T06:00:00.000Z" */
export function scheduleKey(taskType: string, everyMinutes: number, now: Date, scope?: string): string {
  return [taskType, scope, windowStart(everyMinutes, now).toISOString()].filter(Boolean).join(":");
}

/** A manual run gets a one-minute window, so a double click does not queue the same run twice. */
export function manualKey(taskType: string, now: Date, scope?: string): string {
  return scheduleKey(`${taskType}:manual`, 1, now, scope);
}
