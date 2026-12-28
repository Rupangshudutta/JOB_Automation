/**
 * Deterministic, explainable match score. Free, instant, the same for every
 * visitor, and it says why ("matched 7 of 9 skills"). An LLM can re-rank on top
 * (in the browser), but the site never depends on one.
 *
 *   score = 100 x (0.50 skills + 0.25 title + 0.15 seniority + 0.10 recency) x line of work (core/work.ts)
 */
import { describePlace } from "./classify";
import { dropFalseApex, skillBySlug, skillWeight, slugForSkillName } from "./skills";
import { titleTokens } from "./text";
import type { CandidateProfile, JobMatch, JobRecord, ScoreBreakdown, Seniority } from "./types";
import { OTHER_WORK, workFit } from "./work";

export const WEIGHTS = { skills: 0.5, title: 0.25, seniority: 0.15, recency: 0.1 } as const;
/** How a score looks on the page (look.css): 70 and up is strong, 40 to 69 worth a look, below 40 weak. */
export const scoreBand = (score: number): "strong" | "ok" | "weak" => (score >= 70 ? "strong" : score >= 40 ? "ok" : "weak");

const DAY_MS = 86_400_000;
const SENIOR_TITLE = /\b(senior|sr\.?|lead|principal|staff|head|director|architect|manager)\b/i;
const JUNIOR_TITLE = /\b(junior|jr\.?|intern|internship|graduate|trainee|entry[\s-]level|fresher|associate)\b/i;

export function profileSkillSlugs(profile: CandidateProfile): Set<string> {
  const slugs = new Set<string>();
  for (const skill of profile.skills) {
    const slug = slugForSkillName(skill.name);
    if (slug) slugs.add(slug);
  }
  return slugs;
}

/** Share of the job's skill weight the candidate has. A JD asking for 3 skills you have beats one asking for 12. */
export function skillCoverage(jobSkills: readonly string[], have: ReadonlySet<string>): number {
  if (jobSkills.length === 0) return 0;
  let total = 0;
  let matched = 0;
  for (const slug of jobSkills) {
    const weight = skillWeight(slug);
    total += weight;
    if (have.has(slug)) matched += weight;
  }
  const share = total === 0 ? 0 : matched / total;
  // One listed skill says little: a job that only names "Python" must not beat one that names five of yours.
  return jobSkills.length === 1 ? share * 0.6 : share;
}

/** Words half of all tech titles share. They say what kind of work it is, not which job. */
const GENERIC_WORDS = new Set(["developer", "engineer", "programmer", "consultant", "specialist", "analyst", "manager", "software"]);
const wordWeight = (token: string) => (GENERIC_WORDS.has(token) ? 0.5 : 1);
/** A developer, an engineer and a programmer do the same work under different names. */
const roleTokens = (title: string) => [...new Set(titleTokens(title).map((token) => (token === "engineer" || token === "programmer" ? "developer" : token)))];

/**
 * Best overlap between the job title and any of the wanted role titles (0..1). For "Salesforce Developer",
 * another Salesforce job is closer than another developer job.
 */
export function titleSimilarity(jobTitle: string, wanted: readonly string[]): number {
  const jobTokens = new Set(roleTokens(jobTitle));
  if (jobTokens.size === 0) return 0;
  let best = 0;
  for (const role of wanted) {
    let total = 0;
    let shared = 0;
    for (const token of roleTokens(role)) {
      total += wordWeight(token);
      if (jobTokens.has(token)) shared += wordWeight(token);
    }
    if (total > 0) best = Math.max(best, shared / total);
  }
  return best;
}

export function seniorityFit(job: Pick<JobRecord, "title" | "experienceMin">, years: number | null, seniority: Seniority | null): number {
  let fit = 0.7;
  if (job.experienceMin !== null && years !== null) {
    if (job.experienceMin <= years) fit = 1;
    else if (job.experienceMin <= years + 2) fit = 0.6;
    else fit = 0.3; // ranked lower, never hidden: whether to try for a senior job is the visitor's choice
  }
  const junior = seniority === "intern" || seniority === "junior";
  if (junior && SENIOR_TITLE.test(job.title)) fit = Math.min(fit, 0.3);
  if ((seniority === "senior" || seniority === "lead") && JUNIOR_TITLE.test(job.title)) fit = Math.min(fit, 0.4);
  return fit;
}

export function recencyScore(postedAt: number | null, now: number): number {
  if (postedAt === null) return 0.4;
  const days = (now - postedAt) / DAY_MS;
  if (days <= 3) return 1;
  if (days <= 7) return 0.8;
  if (days <= 30) return 0.5;
  return 0.2;
}

export function wantedRoles(profile: CandidateProfile, text?: string): string[] {
  if (text && text.trim()) return [text.trim()];
  return [...profile.targetRoles, ...(profile.headline ? [profile.headline] : [])];
}

export function excerpt(description: string, max = 280): string {
  const flat = description.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}

type ScoredFacts = Pick<JobRecord, "title" | "skills" | "experienceMin" | "postedAt">;
export type Fit = Pick<JobMatch, "score" | "breakdown" | "matchedSkills" | "missingSkills">;

function fitOf(job: ScoredFacts, profile: CandidateProfile, have: ReadonlySet<string>, roles: readonly string[], now: number): Fit {
  const title = titleSimilarity(job.title, roles);
  const breakdown: ScoreBreakdown = {
    skills: skillCoverage(job.skills, have),
    title,
    seniority: seniorityFit(job, profile.totalYears, profile.seniority),
    recency: recencyScore(job.postedAt, now),
    work: workFit(job.title, roles, title, have),
  };
  const score = Math.round(
    100 *
      breakdown.work *
      (WEIGHTS.skills * breakdown.skills +
        WEIGHTS.title * breakdown.title +
        WEIGHTS.seniority * breakdown.seniority +
        WEIGHTS.recency * breakdown.recency),
  );
  const name = (slug: string) => skillBySlug(slug)?.name ?? slug;
  return {
    score,
    breakdown,
    matchedSkills: job.skills.filter((slug) => have.has(slug)).map(name),
    missingSkills: job.skills.filter((slug) => !have.has(slug)).map(name),
  };
}

export function scoreJob(job: JobRecord, profile: CandidateProfile, have: ReadonlySet<string>, roles: readonly string[], now: number): JobMatch {
  const { description, ...rest } = job;
  return { job: { ...rest, excerpt: excerpt(description) }, ...fitOf(job, profile, have, roles, now), scopeReason: describePlace(job) };
}

/**
 * Scores a job in someone's list again without a false "Apex". Null when there is nothing to correct.
 * A list keeps the score that a job had when it was found, so it does not learn of a better skills dictionary by itself.
 */
export function withoutFalseApex(
  job: Pick<JobRecord, "title" | "description" | "experienceMin" | "postedAt"> & { matched: readonly string[]; missing: readonly string[] },
  profile: CandidateProfile,
  text: string | undefined,
  now: number,
): Fit | null {
  const before = [...job.matched, ...job.missing].flatMap((name) => slugForSkillName(name) ?? []);
  const skills = dropFalseApex(before, `${job.title}\n${job.description}`);
  return skills.length === before.length ? null : fitOf({ ...job, skills }, profile, profileSkillSlugs(profile), wantedRoles(profile, text), now);
}

/** Scores every job and sorts best first (newest first on ties). Senior jobs stay in, ranked by how well the level fits. */
export function rankJobs(jobs: readonly JobRecord[], profile: CandidateProfile, text: string | undefined, now: number): JobMatch[] {
  const have = profileSkillSlugs(profile);
  const roles = wantedRoles(profile, text);
  return jobs
    .map((job) => scoreJob(job, profile, have, roles, now))
    .sort((a, b) => b.score - a.score || (b.job.postedAt ?? 0) - (a.job.postedAt ?? 0));
}

/** Below this the job shares almost nothing with the profile: not a good match, however few results there are. */
export const MIN_MATCH = 35;

/** Worth handing to Nana. Jobs in another line of work are left out too. */
export const isGoodMatch = (match: Pick<JobMatch, "score" | "breakdown">): boolean => match.score >= MIN_MATCH && match.breakdown.work > OTHER_WORK;
