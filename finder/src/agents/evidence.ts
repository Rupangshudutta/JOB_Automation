/**
 * What the AI gets to read about the person: the few resume lines and past answers that fit the job or the question.
 *
 * Sending the whole resume every time costs tokens and hides the useful lines from a small model. Every job still
 * goes along as one line, so that no draft can forget one.
 */
import { SearchIndex, type SearchDoc } from "./bm25";
import type { Entry, FactStore } from "./facts";
import type { JobKeyword } from "./job";

export interface FactLine extends SearchDoc {
  kind: "summary" | "bullet" | "skills" | "certification" | "education" | "answer";
  /** The job or project a bullet belongs to. */
  entryId?: string;
}

/** Every fact as one searchable line. Skills the person said no to are not facts, so they are not here. */
export function toFactLines(facts: FactStore): FactLine[] {
  const lines: FactLine[] = [{ id: "summary", kind: "summary", text: facts.summary }];
  for (const entry of facts.entries) {
    for (const group of entry.groups) for (const bullet of group.bullets) lines.push({ id: bullet.id, kind: "bullet", text: bullet.text, entryId: entry.id });
  }
  facts.skillGroups.forEach((group, index) => lines.push({ id: `skills${index + 1}`, kind: "skills", text: `${group.category}: ${group.skills.join(", ")}` }));
  facts.certifications.forEach((text, index) => lines.push({ id: `cert${index + 1}`, kind: "certification", text }));
  facts.education.forEach((item, index) => lines.push({ id: `edu${index + 1}`, kind: "education", text: `${item.degree}, ${item.institution}` }));
  facts.confirmed.filter((item) => item.has).forEach((item, index) =>
    lines.push({ id: `answer${index + 1}`, kind: "answer", text: item.detail ? `${item.skill}: ${item.detail}` : item.skill }),
  );
  return lines.filter((line) => line.text.trim());
}

/** An answer the person gave on an earlier form. */
export interface PastAnswer extends SearchDoc {
  question: string;
  answer: string;
}
export const toPastAnswer = (id: string, question: string, answer: string): PastAnswer => ({ id, question, answer, text: `${question} ${answer}` });

export const BEST_LINES = 12;
/** The newest job is what an employer reads first, so it always brings a few lines. */
const NEWEST_JOB_LINES = 3;

/** The bullets to put in front of the AI for one job: the best matches, plus enough of each job to keep it in the resume. */
export function pickBullets(facts: FactStore, keywords: readonly JobKeyword[], jobTitle: string, limit = BEST_LINES): FactLine[] {
  const bullets = toFactLines(facts).filter((line) => line.kind === "bullet");
  const query = [{ text: jobTitle, weight: 1 }, ...keywords.map((item) => ({ text: item.term, weight: item.must ? 2 : 1 }))];
  const ranked = new SearchIndex(bullets).search(query, bullets.length).map((hit) => hit.doc);
  const inOrder = [...ranked, ...bullets.filter((line) => !ranked.includes(line))];

  const picked = new Set(ranked.slice(0, limit));
  facts.entries.filter((entry) => entry.kind === "job").forEach((entry, index) => {
    const own = inOrder.filter((line) => line.entryId === entry.id);
    const wanted = index === 0 ? NEWEST_JOB_LINES : 1;
    for (const line of own) {
      if (own.filter((item) => picked.has(item)).length >= wanted) break;
      picked.add(line);
    }
  });
  return bullets.filter((line) => picked.has(line)); // in the resume's own order
}

/** One line per job and project, always sent: "j1: Salesforce Developer at Acme, Sept 2025 - Present". */
export function outline(entries: readonly Entry[]): string[] {
  return entries.map((entry) => `${entry.id}: ${entry.title}${entry.organization ? `${entry.kind === "job" ? " at " : ", "}${entry.organization}` : ""}${entry.dates ? `, ${entry.dates}` : ""}`);
}
