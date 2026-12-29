/**
 * The question asker: before a resume is tailored, the person is asked about skills the job wants and the resume does not show.
 *
 * Each skill is asked once, and the person can change the answer later. A yes with a line about where it was used becomes
 * a fact about the person. Learning puts the skill in a line of its own, never under experience. A no keeps it out.
 */
import { z } from "zod";
import { factLines, type FactStore } from "./facts";
import type { JobKeyword } from "./job";
import { canonicalTerm, shows, supports } from "./terms";
import { skillsNamed } from "./truth";

export const SkillAnswerSchema = z.object({
  /** One name for all spellings of a skill (`canonicalTerm`), so "LWC" and "Lightning Web Components" are asked once. */
  key: z.string().trim().min(1).max(80),
  skill: z.string().trim().min(1).max(80),
  has: z.boolean(),
  /** Not used yet, and being learned now. Only ever true when `has` is false. */
  learning: z.boolean().optional(),
  /** Where it was used, in the person's own words. */
  detail: z.string().trim().max(300).nullable(),
});
export type SkillAnswer = z.infer<typeof SkillAnswerSchema>;

export type Choice = "yes" | "learning" | "no";
export const choiceOf = ({ has, learning }: Pick<SkillAnswer, "has" | "learning">): Choice => (has ? "yes" : learning ? "learning" : "no");

export interface SkillQuestion {
  key: string;
  skill: string;
  must: boolean;
  /** The person typed this skill into their profile on Find jobs, so yes is the likely answer. */
  likely: boolean;
}

/** Every skill the job asks for and the resume does not show, answered or not. The required ones come first. */
export function missingSkills(facts: FactStore, keywords: readonly JobKeyword[], typedSkills: readonly string[] = []): SkillQuestion[] {
  const lines = factLines(facts);
  const typed = new Set(typedSkills.map(canonicalTerm));
  return keywords
    .map((item) => ({ key: canonicalTerm(item.term), skill: item.term, must: item.must }))
    .filter((item) => !supports(item.skill, lines))
    .sort((a, b) => Number(b.must) - Number(a.must))
    .map((item) => ({ ...item, likely: typed.has(item.key) }));
}

/** The ones without an answer yet. */
export function openQuestions(facts: FactStore, keywords: readonly JobKeyword[], answers: readonly SkillAnswer[], typedSkills: readonly string[] = []): SkillQuestion[] {
  const answered = new Set(answers.map((answer) => answer.key));
  return missingSkills(facts, keywords, typedSkills).filter((item) => !answered.has(item.key));
}

/** Skills that the person's own request names and the resume does not show. Without a yes, the truth check would refuse them. */
export function skillsInRequest(request: string, facts: FactStore, keywords: readonly JobKeyword[]): SkillQuestion[] {
  const known = new Set(keywords.map((item) => canonicalTerm(item.term)));
  const named = skillsNamed(request).filter((name) => !known.has(canonicalTerm(name)));
  return missingSkills(facts, [...keywords.filter((item) => shows(item.term, request)), ...named.map((term) => ({ term, must: false }))]);
}

/** The resume's facts plus the person's answers, only for skills this job asks for, and for `also`: skills they want in this resume. */
export function withAnswers(facts: FactStore, keywords: readonly JobKeyword[], answers: readonly SkillAnswer[], also: readonly string[] = []): FactStore {
  const byKey = new Map(answers.map((answer) => [answer.key, answer]));
  const lines = factLines(facts);
  const asked = new Set(keywords.map((item) => canonicalTerm(item.term)));
  const wanted = [...keywords, ...also.filter((term) => !asked.has(canonicalTerm(term))).map((term) => ({ term }))];
  const confirmed = wanted.flatMap((item) => {
    const answer = byKey.get(canonicalTerm(item.term));
    return answer ? [{ skill: item.term, has: answer.has, detail: answer.detail, ...(answer.learning && !supports(item.term, lines) && { learning: true }) }] : [];
  });
  return { ...facts, confirmed };
}
