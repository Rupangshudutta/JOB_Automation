import { z } from "zod";

/** Which application forms the worker can fill. Same rules as detect_form in agents/nana_agents/apply/form.py. */
export function fillableForm(url: string): "greenhouse" | "lever" | "ashby" | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname.split("/").filter(Boolean);
  if (host.endsWith("greenhouse.io") && (segments.includes("jobs") || segments.includes("job_app"))) return "greenhouse";
  if (/^jobs(\.eu)?\.lever\.co$/.test(host) && segments.length >= 2) return "lever";
  if (host === "jobs.ashbyhq.com" && segments.length >= 2) return "ashby";
  return null;
}

export const fillBodySchema = z.object({
  /** The employer's application form, when the job's own link is an aggregator page. */
  applyUrl: z
    .string()
    .trim()
    .max(2000)
    .optional()
    .transform((url) => url || undefined),
});
export type FillBody = z.infer<typeof fillBodySchema>;

export const answersBodySchema = z.object({
  answers: z
    .array(
      z.object({
        askId: z.uuid(),
        answer: z.string().trim().min(1, "An answer cannot be empty").max(5000),
        /** global: reuse for every company; company: only this company; no: this application only. */
        remember: z.enum(["global", "company", "no"]),
      }),
    )
    .min(1)
    .max(50),
});
export type AnswersBody = z.infer<typeof answersBodySchema>;

export const answerEditSchema = z.object({ answer: z.string().trim().min(1).max(5000) });
export type AnswerEdit = z.infer<typeof answerEditSchema>;
