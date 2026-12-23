import { z } from "zod";

export const JOB_VIEWS = ["review", "all", "filtered", "approved", "rejected"] as const;
export type JobView = (typeof JOB_VIEWS)[number];

export const listJobsQuerySchema = z.object({
  view: z.enum(JOB_VIEWS).default("review"),
  minScore: z.coerce.number().int().min(0).max(100).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  /** Only jobs the source says were posted in the last N hours (jobs without a posted date are left out). */
  postedWithinHours: z.coerce.number().int().min(1).max(24 * 30).optional(),
});
export type ListJobsQuery = z.infer<typeof listJobsQuerySchema>;

export const jobIdSchema = z.uuid();

export const decisionBodySchema = z.object({
  decision: z.enum(["approve", "reject"]),
  // Blank notes become "no notes", so they never overwrite notes you wrote earlier.
  notes: z
    .string()
    .trim()
    .max(2000)
    .optional()
    .transform((notes) => notes || undefined),
});
export type DecisionBody = z.infer<typeof decisionBodySchema>;
