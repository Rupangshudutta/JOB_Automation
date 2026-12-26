/**
 * BM25: keyword search over a handful of short texts, held in memory.
 *
 * It scores a line higher when it has more of the search words, and counts a rare word for more than a common one.
 * It needs no AI, no database and no tokens, so it runs the same in any browser, with a cloud model or a local one.
 */
import { KNOWN_TERMS, isFiller, stem, words } from "./terms";

/** How much a repeated word adds. 1.2 is the usual value. */
const K1 = 1.2;
/** How much a long line is held back. Low, because one resume line is never very long. */
const B = 0.3;

/** A word's stem, or a skill's name, so that "LWC" finds "Lightning Web Components". Filler words are left out. */
export function searchTokens(text: string): string[] {
  const skills = KNOWN_TERMS.filter(({ regex }) => regex.test(text)).map(({ name }) => `skill:${name}`);
  return [...words(text).filter((word) => !isFiller(word)).map(stem), ...skills];
}

export interface SearchDoc {
  id: string;
  text: string;
}
export interface Hit<T extends SearchDoc> {
  doc: T;
  score: number;
}
export interface QueryPart {
  text: string;
  weight: number;
}

export class SearchIndex<T extends SearchDoc> {
  private readonly entries: { doc: T; counts: Map<string, number>; length: number }[];
  /** In how many lines each word is. */
  private readonly spread = new Map<string, number>();
  private readonly averageLength: number;

  constructor(docs: readonly T[]) {
    this.entries = docs.map((doc) => {
      const tokens = searchTokens(doc.text);
      const counts = new Map<string, number>();
      for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
      return { doc, counts, length: tokens.length };
    });
    for (const { counts } of this.entries) for (const token of counts.keys()) this.spread.set(token, (this.spread.get(token) ?? 0) + 1);
    this.averageLength = this.entries.reduce((sum, entry) => sum + entry.length, 0) / (this.entries.length || 1);
  }

  /** The best lines first. Lines without any of the words are left out; ties keep the order the lines came in. */
  search(query: string | readonly QueryPart[], limit = 5): Hit<T>[] {
    const wanted = new Map<string, number>();
    for (const { text, weight } of typeof query === "string" ? [{ text: query, weight: 1 }] : query) {
      for (const token of new Set(searchTokens(text))) wanted.set(token, Math.max(wanted.get(token) ?? 0, weight));
    }
    return this.entries
      .map(({ doc, counts, length }) => {
        let score = 0;
        for (const [token, weight] of wanted) {
          const count = counts.get(token);
          if (!count) continue;
          const inLines = this.spread.get(token)!;
          const rarity = Math.log(1 + (this.entries.length - inLines + 0.5) / (inLines + 0.5));
          score += weight * rarity * ((count * (K1 + 1)) / (count + K1 * (1 - B + (B * length) / this.averageLength)));
        }
        return { doc, score };
      })
      .filter((hit) => hit.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }
}
