/**
 * A posting that a person pasted: a job from LinkedIn, Naukri or anywhere else that Nana may not read by itself.
 *
 * Nothing here opens the link. The words come from the person's own clipboard, and become the same facts that a job
 * from one of the job sources has, so that it is scored and worked on in the same way.
 */
import { z } from "zod";
import { FitSchema } from "./applications";
import { classifyPlace } from "./classify";
import { profileSkillSlugs, scoreJob, wantedRoles } from "./score";
import { findSkills } from "./skills";
import { parseExperienceMin } from "./text";
import { WORK_MODES, type CandidateProfile } from "./types";

/** Far more than the longest postings, and still small enough for one request in any script. */
export const MAX_PASTED = 20_000;

export const PastedJobSchema = z.object({
  title: z.string().trim().min(2).max(200),
  company: z.string().trim().min(1).max(120),
  location: z.string().trim().max(200).nullable(),
  url: z.url({ protocol: /^https$/ }).max(2000),
  description: z.string().trim().min(1).max(MAX_PASTED),
  workMode: z.enum(WORK_MODES),
  experienceMin: z.number().int().min(0).max(40).nullable(),
  fit: FitSchema,
});
export type PastedJob = z.infer<typeof PastedJobSchema>;

export interface Pasted {
  text: string;
  url: string;
  title: string;
  company: string;
  location: string;
}

/** Where a copied page goes on with other jobs. Their skills must not count for this one. */
const OTHER_JOBS = /^(?:similar jobs|people also viewed|more jobs|jobs you (?:might|may) be interested in|roles you (?:might|may) be interested in|(?:set alert|get alerts) for similar jobs|beware of imposters)\b/i;
/** Naukri writes "2 - 5 years" on a line of its own, without the word experience. */
const YEARS_LINE = /^(\d{1,2})\s*(?:-|–|to)\s*\d{1,2}\s*(?:years?|yrs?)$/i;
const linesOf = (text: string): string[] => text.split(/\r?\n/).map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim());

export function ownPart(text: string): string {
  const lines = linesOf(text);
  const end = lines.findIndex((line, place) => OTHER_JOBS.test(line) && lines.slice(0, place).join("\n").length >= 200);
  return (end < 0 ? lines : lines.slice(0, end)).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

const BODY = /^(?:about the job|job description)$/i;

/** The posting without the page's own buttons and labels above it. Kept whole when a full sentence stands there. */
function withoutPageHead(text: string): string {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => BODY.test(line));
  const body = lines.slice(start).join("\n");
  return start > 0 && body.length >= 100 && lines.slice(0, start).every((line) => line.length <= 100) ? body : text;
}

const ROLE = /\b(?:developer|engineer|programmer|architect|consultant|specialist|analyst|manager|administrator|admin|lead|designer|tester|scientist|intern|associate|executive|officer|head|director|sde|swe)\b/i;
const NOISE = /^(?:logo|share|save|saved|apply|easy apply|show more options|follow|register to apply|login to apply|promoted.*|\d[\d.,]*\+?(?: reviews?| ratings?)?|.*\blogo|job description|about the job|responses managed off linkedin|send me jobs like this)$/i;

/**
 * The title, company and place that a copied posting seems to start with. LinkedIn writes the company above the title,
 * Naukri below it. Only a first guess for the person to check.
 */
export function guessPosting(text: string): Pick<Pasted, "title" | "company" | "location"> {
  const lines = linesOf(text).filter((line) => line && !NOISE.test(line)).slice(0, 12);
  const at = lines.findIndex((line) => line.length <= 120 && ROLE.test(line) && !/[.!?:]$/.test(line));
  if (at < 0) return { title: "", company: "", location: "" };
  const name = (line: string | undefined): string => (line && line.length <= 80 && !/[.!?:]$/.test(line) ? line : "");
  const rest = lines.slice(at + 1, at + 7);
  const dotted = rest.find((line) => / · /.test(line)); // "Kolkata, West Bengal, India · 2 days ago · 40 applicants"
  const first = dotted?.split(" · ")[0]!.trim() ?? "";
  const company = name(at > 0 ? lines[at - 1] : lines[1]);
  const placed = rest.find((line) => line !== company && line.length <= 80 && !YEARS_LINE.test(line) && !ROLE.test(line) && classifyPlace({ location: line }).countries.length > 0) ?? "";
  return { title: lines[at]!, company, location: dotted ? first : placed };
}

/** What is wrong with it, in words for the person, or null. */
export function whatIsMissing({ text, url, title, company }: Pasted): string | null {
  if (ownPart(text).length < 100) return "Paste the whole posting, with what the job asks for. Nana needs it to tailor your resume.";
  if (ownPart(text).length > MAX_PASTED) return `That is more than ${MAX_PASTED.toLocaleString("en")} characters. Paste only the posting itself.`;
  if (title.trim().length < 2 || !company.trim()) return "Add the job title and the company.";
  if (!PastedJobSchema.shape.url.safeParse(url.trim()).success) return "Add the posting's link. It starts with https://.";
  return null;
}

/** The posting as facts, and how well it fits. */
export function readPasted(pasted: Pasted, profile: CandidateProfile, wanted: string | undefined, now: number): PastedJob {
  const whole = ownPart(pasted.text);
  const description = withoutPageHead(whole);
  const title = pasted.title.trim();
  const company = pasted.company.trim();
  const url = pasted.url.trim();
  const location = pasted.location.trim() || null;
  // Without a stated way of working, "remote" in the first lines is the page's own label, and further down only talk.
  const head = linesOf(whole).slice(0, 15).join(" ");
  const stated = /\bhybrid\b/i.test(head) ? "hybrid" : /\bremote\b|\bwork from home\b/i.test(head) ? "remote" : /\bon-?site\b|\bin office\b/i.test(head) ? "office" : null;
  const place = classifyPlace({ location, title, statedMode: stated });
  const years = linesOf(whole).map((line) => YEARS_LINE.exec(line)?.[1]).find(Boolean);
  const experienceMin = parseExperienceMin(whole) ?? (years ? Number(years) : null);
  const job = { id: "", source: "pasted", url, applyUrl: url, title, company, location, ...place, skills: findSkills(`${title}\n${description}`), experienceMin, postedAt: null, description, sourceCredit: { label: "", url } };
  const { score, matchedSkills, missingSkills } = scoreJob(job, profile, profileSkillSlugs(profile), wantedRoles(profile, wanted), now);
  return { title, company, location, url, description, workMode: place.workMode, experienceMin, fit: { score, matched: matchedSkills.slice(0, 40), missing: missingSkills.slice(0, 40) } };
}
