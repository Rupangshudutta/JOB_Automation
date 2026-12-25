import { z } from "zod";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const webAddress = z
  .string()
  .trim()
  .max(2000)
  .refine((value) => /^https?:\/\//i.test(value) && URL.canParse(value), "must be a web address");
/** Text fields are cut, not refused: one job with a very long description must not stop a run. */
const cut = (length: number) => z.string().transform((value) => value.trim().slice(0, length));

const postingSchema = z.object({
  title: z.string().trim().min(1).max(300),
  company: z.string().trim().min(1).max(200),
  url: webAddress,
  applyUrl: webAddress,
  location: z.string().trim().max(300).nullable().default(null),
  source: z.string().trim().max(40).default("job-finder"),
  description: cut(20_000).default(""),
  skills: z.array(cut(60)).max(60).default([]),
  postedAt: z.iso.datetime().nullable().default(null),
});
export type RunPosting = z.infer<typeof postingSchema>;

/** What the Job Finder site sends when Go with AI is pressed. */
export const startRunSchema = z.object({
  resume: z.object({
    name: cut(200),
    text: z.string().trim().min(50, "the resume text is too short").max(100_000),
    /** The PDF as uploaded, when the page still has it. A resume kept from an earlier visit is text only. */
    pdfBase64: z
      .string()
      .max(8_000_000, "the resume file is too large")
      .regex(/^JVBER[A-Za-z0-9+/]+={0,2}$/, "must be a PDF file") // "%PDF" in base64
      .optional(),
  }),
  profile: z.object({
    headline: cut(120).nullable().default(null),
    targetRoles: z.array(cut(80)).max(8).default([]),
    skills: z.array(cut(60)).max(80).default([]),
    totalYears: z.number().min(0).max(50).nullable().default(null),
  }),
  jobs: z.array(postingSchema).min(1, "there are no jobs to work on").max(50),
  limits: z.object({
    jobs: z.number().int().min(1).max(20),
    tokens: z.number().int().min(1000).max(5_000_000),
    minutes: z.number().int().min(5).max(600),
  }),
  llm: z.object({
    provider: z.enum(["openai", "claude"]),
    baseUrl: webAddress.refine((value) => {
      const url = new URL(value);
      return url.protocol === "https:" || LOOPBACK.has(url.hostname);
    }, "must be https, unless the model runs on this computer"),
    model: z.string().trim().min(1).max(200),
    apiKey: z.string().trim().max(500).default(""),
    contextTokens: z.number().int().min(1024).max(10_000_000).nullable().default(null),
  }),
});
export type StartRunBody = z.infer<typeof startRunSchema>;
