/**
 * Reading a job posting: which part says what is required, and which words are the job's keywords.
 */
import { z } from "zod";
import { canonicalTerm, isFiller, knownTerm, shows, skillKey, words } from "./terms";

export interface Job {
  title: string;
  company: string;
  description: string;
}

// ── parts of the posting ─────────────────────────────────────────────────────

export const JOB_PARTS = ["requirements", "duties", "other"] as const;
export type JobPart = (typeof JOB_PARTS)[number];

const HEADINGS: readonly [JobPart, RegExp][] = [
  ["other", /about (?:us|the company|the team)|who we are|our (?:mission|story|values|culture)|benefits|perks|what we offer|compensation|salary|equal opportunity|how to apply|privacy/i],
  ["requirements", /requirement|qualification|must[- ]have|nice[- ]to[- ]have|good to have|you have|you bring|you.ll need|looking for|about you|who you are|skills|experience|tech stack/i],
  ["duties", /responsibilit|what you.ll|you will|duties|the role|this role|day[- ]to[- ]day|your impact|job description|key tasks/i],
];
const MAX_HEADING_WORDS = 8;

function headingPart(line: string): JobPart | null {
  const text = line.replace(/^[#*\s]+|[*:\s]+$/g, "");
  if (!text || text.split(/\s+/).length > MAX_HEADING_WORDS || /[.;,]$/.test(text) || /^[•\-–▪]/.test(text)) return null;
  return HEADINGS.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
}

/** The posting split by its own headings. Lines before the first heading, or under one we do not know, are "other". */
export function jobParts(description: string): Record<JobPart, string> {
  const parts: Record<JobPart, string[]> = { requirements: [], duties: [], other: [] };
  let current: JobPart = "other";
  for (const line of description.split(/\r?\n/)) {
    if (!line.trim()) continue;
    current = headingPart(line) ?? current;
    parts[current].push(line.trim());
  }
  return { requirements: parts.requirements.join("\n"), duties: parts.duties.join("\n"), other: parts.other.join("\n") };
}

/** The posting cut to a length, keeping what matters: requirements first, then duties, then the rest. */
export function jobBrief(description: string, maxChars: number): string {
  if (description.length <= maxChars) return description;
  const parts = jobParts(description);
  return JOB_PARTS.map((part) => parts[part]).filter(Boolean).join("\n\n").slice(0, maxChars);
}

// ── keywords ─────────────────────────────────────────────────────────────────

export const JobKeywordSchema = z.object({
  /** 1 to 5 words, as the posting writes them. */
  term: z.string().trim().min(1),
  /** True when the job requires it, false when it is only nice to have. */
  must: z.boolean(),
});
export type JobKeyword = z.infer<typeof JobKeywordSchema>;

export const MAX_KEYWORDS = 24;
const MAX_TERM_WORDS = 5;
/** Traits, terms of work and degrees. A tracking system may look for them, but no resume line can prove them. */
const SOFT =
  /communicat|collaborat|team ?(?:work|player)|leadership|passion|motivat|self.?start|problem.?solv|detail|ownership|fast.?paced|interpersonal|analytical|curio|proactive|english|degree|bachelor|years?|salary|benefit|insurance|remote|hybrid/i;

/**
 * The keywords worth keeping. `found` comes from an AI and `listed` from the site's skills dictionary. A term stays only
 * if the posting really has it, it names a skill, and no other spelling of it is in the list already.
 */
export function cleanKeywords(found: readonly JobKeyword[], listed: readonly string[], job: Pick<Job, "title" | "description">): JobKeyword[] {
  const text = `${job.title}\n${job.description}`;
  const must = new Map(found.map((item) => [canonicalTerm(item.term), item.must]));
  const kept = new Map<string, JobKeyword>();
  for (const item of [...found, ...listed.map((term) => ({ term, must: true }))]) {
    const term = item.term.replace(/\s+/g, " ").replace(/^[\s.,;:]+|[\s.,;:]+$/g, "");
    if (!term || term.split(" ").length > MAX_TERM_WORDS) continue;
    const name = canonicalTerm(term);
    const saysNothing = !knownTerm(term) && words(term).every(isFiller);
    if (kept.has(name) || !skillKey(term) || saysNothing || SOFT.test(term) || !shows(term, text)) continue;
    kept.set(name, { term, must: must.get(name) ?? item.must });
  }
  return [...kept.values()].slice(0, MAX_KEYWORDS);
}
