/** Small pure helpers for the template. No Angular here, so they are easy to test. */

/** "just now", "5 min ago", "3 h ago", "2 d ago"; "date not stated" when the source gave no date. */
export function timeAgo(iso: string | null, now: Date = new Date()): string {
  if (!iso) return 'date not stated';
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return 'date not stated';
  const minutes = Math.floor((now.getTime() - then) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

/**
 * Only http(s) links become clickable. Job links come from third-party sites, so a
 * "javascript:" or "data:" value must never reach an href.
 */
export function safeUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
  } catch {
    return null;
  }
}

export type ScoreBand = 'strong' | 'ok' | 'weak';

/** Same cut-offs as the scoring guide: 70 and up is strong, 40 to 69 worth a look, below 40 weak. */
export function scoreBand(score: number): ScoreBand {
  if (score >= 70) return 'strong';
  return score >= 40 ? 'ok' : 'weak';
}

/** Reads a list of strings out of a JSON blob of unknown shape (the stored scorer result). */
export function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}
