/**
 * The question asker: before a resume is tailored, the person is asked about skills the job wants and the resume does not show.
 *
 * Each skill is asked once, ever. A yes with a line about where it was used becomes a fact about the person, and a no
 * keeps that skill out of every resume.
 */
import { z } from "zod";
import { factLines, type FactStore } from "./facts";
import type { JobKeyword } from "./job";
import { canonicalTerm, supports } from "./terms";

/** One job never asks about more skills than this. The required ones come first. */
export const MAX_QUESTIONS = 8;

export const SkillAnswerSchema = z.object({
  /** One name for all spellings of a skill (`canonicalTerm`), so "LWC" and "Lightning Web Components" are asked once. */
  key: z.string().trim().min(1).max(80),
  skill: z.string().trim().min(1).max(80),
  has: z.boolean(),
  /** Where it was used, in the person's own words. */
  detail: z.string().trim().max(300).nullable(),
});
export type SkillAnswer = z.infer<typeof SkillAnswerSchema>;

export interface SkillQuestion {
  key: string;
  skill: string;
  must: boolean;
  /** The person typed this skill into their profile on Find jobs, so yes is the likely answer. */
  likely: boolean;
}

export function openQuestions(facts: FactStore, keywords: readonly JobKeyword[], answers: readonly SkillAnswer[], typedSkills: readonly string[] = []): SkillQuestion[] {
  const lines = factLines(facts);
  const answered = new Set(answers.map((answer) => answer.key));
  const typed = new Set(typedSkills.map(canonicalTerm));
  return keywords
    .map((item) => ({ key: canonicalTerm(item.term), skill: item.term, must: item.must }))
    .filter((item) => !supports(item.skill, lines))
    .sort((a, b) => Number(b.must) - Number(a.must))
    .slice(0, MAX_QUESTIONS)
    .filter((item) => !answered.has(item.key))
    .map((item) => ({ ...item, likely: typed.has(item.key) }));
}

/** The resume's facts plus the person's answers, only for skills this job asks for. */
export function withAnswers(facts: FactStore, keywords: readonly JobKeyword[], answers: readonly SkillAnswer[]): FactStore {
  const byKey = new Map(answers.map((answer) => [answer.key, answer]));
  const confirmed = keywords.flatMap((item) => {
    const answer = byKey.get(canonicalTerm(item.term));
    return answer ? [{ skill: item.term, has: answer.has, detail: answer.detail }] : [];
  });
  return { ...facts, confirmed };
}
