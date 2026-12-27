/**
 * What the page remembers between visits: the resume's text, the profile fields as typed, and the
 * search choices. All of it stays in this browser's localStorage; none of it is sent anywhere by saving.
 * The AI settings are kept separately, in llm.ts, because the API key has its own rule.
 */
import { z } from "zod";
import { seniorityFromYears } from "../core/profile";
import { CandidateProfileSchema, HOW_OPTIONS, WHERE_OPTIONS, type CandidateProfile } from "../core/types";

const KEY = "jobfinder.saved";

const SavedSchema = z.object({
  /** Raise this when the shape changes, so an old copy is dropped instead of misread. */
  version: z.literal(1),
  resume: z.object({ name: z.string(), text: z.string() }),
  /** The profile drafted from the resume: the source of evidence lines and home country. */
  draft: CandidateProfileSchema,
  /** The form exactly as typed, including half-finished edits. */
  fields: z.object({ headline: z.string(), years: z.string(), roles: z.string(), skills: z.string() }),
  search: z.object({
    mode: z.enum(["auto", "role", "headline"]),
    text: z.string(),
    where: z.array(z.enum(WHERE_OPTIONS)),
    how: z.array(z.enum(HOW_OPTIONS)),
    unclear: z.boolean(),
    days: z.string(),
  }),
});
export type SavedState = z.infer<typeof SavedSchema>;

/** The last saved state, or null when there is none or it cannot be read. */
export function loadSaved(): SavedState | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (SavedSchema.safeParse(JSON.parse(raw)).data ?? null) : null;
  } catch {
    return null;
  }
}

/** False when the browser refuses to store it (storage full, or blocked in a private window). */
export function save(state: SavedState): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function clearSaved(): void {
  localStorage.removeItem(KEY);
}

const splitList = (text: string): string[] => [...new Set(text.split(/[,\n]/).map((part) => part.trim()).filter(Boolean))];

/** The profile as the person edited it. Evidence lines are kept for skills that are still listed. */
export function profileFromFields(fields: SavedState["fields"], draft: CandidateProfile | null): CandidateProfile {
  const typed = fields.years.trim() === "" ? NaN : Number(fields.years);
  const years = Number.isFinite(typed) ? Math.min(50, Math.max(0, typed)) : null;
  const evidence = new Map((draft?.skills ?? []).map((skill) => [skill.name.toLowerCase(), skill.evidence]));
  const headline = fields.headline.trim() || null;
  const roles = splitList(fields.roles).slice(0, 8);
  return {
    headline,
    targetRoles: roles.length ? roles : headline ? [headline] : [],
    skills: splitList(fields.skills).slice(0, 80).map((name) => ({ name: name.slice(0, 60), evidence: evidence.get(name.toLowerCase()) ?? "" })),
    totalYears: years,
    seniority: seniorityFromYears(years),
    homeCountry: draft?.homeCountry ?? null,
  };
}

/** What Find jobs would send for these choices. Throws a sentence that says what is missing. */
export function searchBody(profile: CandidateProfile, search: SavedState["search"], limit: number): Record<string, unknown> {
  const text = search.text.trim();
  if (search.mode !== "auto" && !text) throw new Error("Type a role or headline, or choose 'My profile'.");
  if (search.mode === "auto" && !profile.targetRoles.length && !profile.skills.length) throw new Error("Add at least one role or skill to your profile first.");
  return {
    profile,
    mode: search.mode,
    ...(search.mode === "auto" ? {} : { text }),
    where: search.where,
    how: search.how,
    includeUnclear: search.unclear,
    ...(search.days ? { postedWithinDays: Number(search.days) } : {}),
    limit,
  };
}
