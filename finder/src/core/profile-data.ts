/** What Nana's screen and the Worker send each other about a person's resume, answers and keywords. */
import { z } from "zod";
import { FactStoreSchema, type FactStore } from "../agents/facts";
import { JobKeywordSchema, MAX_KEYWORDS, type JobKeyword } from "../agents/job";
import { SkillAnswerSchema, type SkillAnswer } from "../agents/questions";

export const SaveProfileSchema = z.object({
  /** The answers about skills are kept on their own, so they are not part of this. */
  facts: FactStoreSchema.omit({ confirmed: true }),
  source: z.string().regex(/^[a-f0-9]{64}$/),
});
export type SaveProfile = z.infer<typeof SaveProfileSchema>;

export interface StoredProfile {
  facts: FactStore;
  source: string;
  updatedAt: number;
}
/** Everything Nana knows about the person, in one request. */
export interface AboutMe {
  profile: StoredProfile | null;
  answers: SkillAnswer[];
}

export const SaveAnswersSchema = z.object({ answers: z.array(SkillAnswerSchema).min(1).max(40) });
export const ForgetAnswerSchema = z.object({ key: SkillAnswerSchema.shape.key });

export const SaveKeywordsSchema = z.object({ keywords: z.array(JobKeywordSchema).max(MAX_KEYWORDS), note: z.string().max(600).nullable() });
export interface StoredKeywords {
  keywords: JobKeyword[];
  note: string | null;
}
