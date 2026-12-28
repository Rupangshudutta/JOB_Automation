/** Small pure helpers for the template. No Angular here, so they are easy to test. */

/** "just now", "5 min ago", "3 h ago", "2 d ago"; "date not stated" when the source gave no date. */
export function timeAgo(at: number | null, now = Date.now()): string {
  if (at === null) return 'date not stated';
  const minutes = Math.floor((now - at) / 60_000);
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

/** The new line in parts. The fresh ones are the words that the old line does not have, or has somewhere else. */
export function newWords(before: string, after: string): { text: string; fresh: boolean }[] {
  const old = before.split(/\s+/).filter(Boolean);
  const words = after.split(/(\s+)/).filter(Boolean); // the spaces are kept, as parts of their own
  const same = (a: number, b: number): boolean => old[a]!.toLowerCase() === words[b]!.toLowerCase();
  // kept[a][b]: how many words can stay from here on (the longest common subsequence).
  const kept = Array.from({ length: old.length + 1 }, () => new Array<number>(words.length + 1).fill(0));
  for (let a = old.length - 1; a >= 0; a--) {
    for (let b = words.length - 1; b >= 0; b--) kept[a]![b] = same(a, b) ? kept[a + 1]![b + 1]! + 1 : Math.max(kept[a + 1]![b]!, kept[a]![b + 1]!);
  }
  const fresh = words.map(() => true);
  for (let a = 0, b = 0; a < old.length && b < words.length; ) {
    if (same(a, b)) {
      fresh[b++] = false;
      a++;
    } else if (kept[a + 1]![b]! >= kept[a]![b + 1]!) a++;
    else b++;
  }
  const parts: { text: string; fresh: boolean }[] = [];
  words.forEach((word, b) => {
    const isNew = word.trim() ? fresh[b]! : Boolean(fresh[b - 1] && fresh[b + 1]); // a space counts only between two new words
    const last = parts.at(-1);
    if (last?.fresh === isNew) last.text += word;
    else parts.push({ text: word, fresh: isNew });
  });
  return parts;
}
