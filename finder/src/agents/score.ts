/**
 * How well one resume matches one posting, from 0 to 100, worked out by code.
 *
 * Employers' tracking systems all differ and none publishes a score, so this is Nana's own measure of what they are
 * known to look at: the posting's keywords in the resume, in its own wording; the job title; the usual sections; and
 * contact details. A keyword counts only when the person's facts support it, and for half when they are still learning it. The rest is
 * listed as missing.
 */
import { experienceText, resumeText, type ResumeContent } from "./draft";
import { factLines, workLines, type FactStore } from "./facts";
import type { JobKeyword } from "./job";
import { shows, supports, words } from "./terms";

/** The score to aim for, and the one that is good enough to show and apply with. */
export const TARGET_SCORE = 98;
export const GOOD_SCORE = 96;

/** An employer's system finds the word, but the person has not used the skill yet. */
const LEARNING_SHARE = 0.5;

const POINTS = { keywords: 65, inUse: 10, title: 10, sections: 10, contact: 5 } as const;

export interface ScoreReport {
  score: number;
  parts: Record<keyof typeof POINTS, number>;
  covered: string[];
  /** Only in the line "Currently learning". */
  learning: string[];
  missing: string[];
  /** Covered, and the facts show it in real work, but this resume only names it in the skills list. */
  onlyListed: string[];
}

const share = (part: number, whole: number): number => (whole ? part / whole : 1);

export function scoreResume(content: ResumeContent, facts: FactStore, keywords: readonly JobKeyword[], jobTitle: string): ScoreReport {
  const { learning = [], ...known } = content;
  const text = resumeText(known);
  const experience = experienceText(content);
  const work = workLines(facts);
  const weight = (items: readonly JobKeyword[]): number => items.reduce((sum, item) => sum + (item.must ? 2 : 1), 0);

  const covered = keywords.filter((item) => shows(item.term, text));
  const learned = keywords.filter((item) => !covered.includes(item) && shows(item.term, learning.join("\n")));
  const canShow = covered.filter((item) => supports(item.term, work));
  const onlyListed = canShow.filter((item) => !shows(item.term, experience));
  const titleWords = new Set(words(jobTitle).filter((word) => word.length > 1));
  const resumeWords = new Set(words(text));

  const parts = {
    keywords: POINTS.keywords * share(weight(covered) + LEARNING_SHARE * weight(learned), weight(keywords)),
    inUse: POINTS.inUse * share(canShow.length - onlyListed.length, canShow.length),
    title: POINTS.title * share([...titleWords].filter((word) => resumeWords.has(word)).length, titleWords.size),
    sections:
      (content.summary ? 3 : 0) +
      (content.skillGroups.some((group) => group.skills.length) ? 3 : 0) +
      (content.entries.some((entry) => entry.groups.length) ? 3 : 0) +
      (content.education.length || content.certifications.length ? 1 : 0),
    contact: (facts.contact.email ? 3 : 0) + (facts.contact.phone ? 2 : 0),
  };
  const total = Object.values(parts).reduce((sum, part) => sum + part, 0);
  return {
    // Rounded down, so that 98 is shown only when it was really reached.
    score: Math.floor(total + 1e-9),
    parts,
    covered: covered.map((item) => item.term),
    learning: learned.map((item) => item.term),
    missing: keywords.filter((item) => !covered.includes(item) && !learned.includes(item)).map((item) => item.term),
    onlyListed: onlyListed.map((item) => item.term),
  };
}

/** What code can add without an AI: the role applied for, and the posting's wording for skills the facts support. */
export function addWording(content: ResumeContent, facts: FactStore, keywords: readonly JobKeyword[], jobTitle: string): ResumeContent {
  const result: ResumeContent = { ...content, targetRole: jobTitle };
  const text = resumeText(result);
  const lines = factLines(facts);
  const extra = keywords.filter((item) => !shows(item.term, text) && supports(item.term, lines)).map((item) => item.term);
  return extra.length ? { ...result, skillGroups: [...result.skillGroups, { category: "Related", skills: extra }] } : result;
}
