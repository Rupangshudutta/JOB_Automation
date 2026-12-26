/**
 * Contracts shared by the browser app and the Worker API.
 *
 * Each schema is written once with Zod: the API validates requests with it, the
 * browser validates LLM output with it, and TypeScript types are derived from it,
 * so the three can never drift apart.
 */
import { z } from "zod";

export const WORK_MODES = ["remote", "hybrid", "office", "unknown"] as const;
export type WorkMode = (typeof WORK_MODES)[number];

/** Where a remote job may be done from. "not_remote" for hybrid and office jobs. */
export const REMOTE_SCOPES = ["worldwide", "countries", "unknown", "not_remote"] as const;
export type RemoteScope = (typeof REMOTE_SCOPES)[number];

export const SENIORITIES = ["intern", "junior", "mid", "senior", "lead"] as const;
export type Seniority = (typeof SENIORITIES)[number];

export const CandidateSkillSchema = z.object({
  name: z.string().trim().min(1).max(60),
  /** The resume line the skill was found in, so the user can check it. */
  evidence: z.string().max(240).default(""),
});

export const CandidateProfileSchema = z.object({
  headline: z.string().trim().max(120).nullable(),
  targetRoles: z.array(z.string().trim().min(1).max(80)).max(8),
  skills: z.array(CandidateSkillSchema).max(80),
  totalYears: z.number().min(0).max(50).nullable(),
  seniority: z.enum(SENIORITIES).nullable(),
  /** ISO 3166-1 alpha-2, for example "IN". */
  homeCountry: z.string().length(2).toUpperCase().nullable(),
});
export type CandidateProfile = z.infer<typeof CandidateProfileSchema>;

/** The two checkbox groups. An empty list means "any". */
export const WHERE_OPTIONS = ["india", "international"] as const;
export const HOW_OPTIONS = ["remote", "hybrid", "office"] as const;
export type WhereOption = (typeof WHERE_OPTIONS)[number];
export type HowOption = (typeof HOW_OPTIONS)[number];

export const SearchRequestSchema = z.object({
  profile: CandidateProfileSchema,
  /** auto: search with the profile's roles; role/headline: search with `text`. */
  mode: z.enum(["auto", "role", "headline"]),
  text: z.string().trim().max(120).optional(),
  where: z.array(z.enum(WHERE_OPTIONS)).max(2).default([]),
  how: z.array(z.enum(HOW_OPTIONS)).max(3).default([]),
  includeUnclear: z.boolean().default(false),
  postedWithinDays: z.number().int().min(1).max(90).optional(),
  limit: z.number().int().min(1).max(50).default(30),
  /** Leaves out the sources whose terms do not allow a page behind a sign-in. */
  forNana: z.boolean().default(false),
});
export type SearchRequest = z.infer<typeof SearchRequestSchema>;

/** One job as it is stored and shown. Facts only: nothing here depends on who is searching. */
export interface JobRecord {
  id: string;
  source: string;
  url: string;
  applyUrl: string;
  title: string;
  company: string;
  location: string | null;
  workMode: WorkMode;
  /** True when work mode was not stated and was read from a listed city ("office"). */
  workModeInferred: boolean;
  countries: string[];
  remoteScope: RemoteScope;
  inIndia: boolean;
  international: boolean;
  skills: string[];
  experienceMin: number | null;
  postedAt: number | null;
  description: string;
  sourceCredit: { label: string; url: string };
}

export interface ScoreBreakdown {
  skills: number;
  title: number;
  seniority: number;
  recency: number;
  /** 1 your line of work, 0.75 near it, 0.35 another one. The rest of the score is multiplied by it. */
  work: number;
}

export interface JobMatch {
  job: Omit<JobRecord, "description"> & { excerpt: string };
  score: number;
  breakdown: ScoreBreakdown;
  matchedSkills: string[];
  missingSkills: string[];
  scopeReason: string;
  /** Other places the same opening is listed in. Its repeats are not shown on their own. */
  alsoIn?: string[];
}

export interface SourceStatus {
  unit: string;
  status: "ok" | "empty" | "blocked" | "error" | "gone" | "skipped" | "never";
  lastRunAt: number | null;
  lastError: string | null;
  lastCount: number | null;
}

export interface SearchResponse {
  matches: JobMatch[];
  candidates: number;
  /** Copies of an opening that is already in the list. */
  repeats: number;
  sources: SourceStatus[];
}

/** What the LLM returns when it re-ranks one job. Validated before use. */
export const LlmFitSchema = z.object({
  id: z.coerce.string(),
  score: z.number().min(0).max(100).transform(Math.round),
  reasons: z.array(z.string().max(200)).max(4),
  missing: z.array(z.string().max(80)).max(6),
});
export const LlmFitListSchema = z.object({ results: z.array(LlmFitSchema).max(20) });
export type LlmFit = z.infer<typeof LlmFitSchema>;

/** What one step of Nana's Refresh did. */
export interface SourceCheck {
  /** The source that was asked, or null when every source was asked a short while ago. */
  source: string | null;
  /** False when that source could not be read. */
  answered: boolean;
  /** Openings that were not known before. */
  added: number;
  /** Today's room for new openings in the free database is used up. */
  full: boolean;
}
