/** What Nana's screen and the Worker send each other about a person's resume, answers and keywords. */
import { z } from "zod";
import type { ResumeContent } from "../agents/draft";
import { EducationSchema, EntrySchema, FactStoreSchema, SkillGroupSchema, type FactStore } from "../agents/facts";
import { FormFieldSchema, SavedAnswerSchema, type SavedAnswer } from "../agents/form";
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
  formAnswers: SavedAnswer[];
}

export const SaveAnswersSchema = z.object({ answers: z.array(SkillAnswerSchema).min(1).max(40) });
export const ForgetAnswerSchema = z.object({ key: SkillAnswerSchema.shape.key });

export const SaveKeywordsSchema = z.object({ keywords: z.array(JobKeywordSchema).max(MAX_KEYWORDS), note: z.string().max(600).nullable() });
export interface StoredKeywords {
  keywords: JobKeyword[];
  note: string | null;
}

const line = z.string().max(2000);
const ContentSchema: z.ZodType<ResumeContent> = z.object({
  headline: line.nullable(),
  targetRole: line.nullable(),
  summary: line,
  sourceSummary: line,
  skillGroups: z.array(SkillGroupSchema),
  entries: z.array(
    EntrySchema.omit({ groups: true, start: true }).extend({
      groups: z.array(z.object({ name: line.nullable(), subtitle: line.nullable(), bullets: z.array(z.object({ sourceId: line, text: line, sourceText: line, changed: z.boolean() })) })),
    }),
  ),
  education: z.array(EducationSchema),
  certifications: z.array(line),
  additional: z.array(line),
});
const points = z.number().min(0).max(100);
/** A tailored resume with how it came about. The PDF is made from this in the browser whenever it is needed. */
export const StoredResumeSchema = z.object({
  content: ContentSchema,
  score: points.int(),
  /** What the resume scored before Nana reworded it. */
  before: points.int(),
  missing: z.array(line).max(MAX_KEYWORDS),
  rounds: z.number().int().min(0).max(20),
  /** False when no reworded version passed the truth check, so this is the person's own resume. */
  tailored: z.boolean(),
  note: line.nullable(),
  /** When the facts it was made from were saved. With newer facts, it should be made again. */
  factsFrom: z.number().int(),
});
export type StoredResume = z.infer<typeof StoredResumeSchema>;

export const SaveFormAnswersSchema = z.object({ answers: z.array(SavedAnswerSchema).min(1).max(60) });
export const ForgetFormAnswerSchema = SavedAnswerSchema.pick({ key: true, company: true });

const answer = z.string().max(4000).nullable();
/** One question of an employer's form, and what became of it. */
export const StoredFieldSchema = FormFieldSchema.omit({ index: true }).extend({
  action: z.enum(["fill", "ask", "blank", "leave"]),
  value: answer,
  suggestion: answer,
  reason: z.string().max(5000),
  /** The person gave this answer for this job. It is used again when the form is opened again. */
  confirmed: z.boolean(),
  /** Whether the page took the value, or null when nothing was filled in yet. */
  ok: z.boolean().nullable(),
  detail: z.string().max(500),
});
export type StoredField = z.infer<typeof StoredFieldSchema>;
export const StoredFormSchema = z.object({ url: z.string().max(2000), fields: z.array(StoredFieldSchema).max(120) });
export type StoredForm = z.infer<typeof StoredFormSchema>;
