/**
 * What the page remembers between visits: the resume's text, the profile fields as typed, and the
 * search choices. All of it stays in this browser's localStorage; none of it is sent anywhere by saving.
 * The AI settings are kept separately, in llm.ts, because the API key has its own rule.
 */
import { z } from "zod";
import { CandidateProfileSchema, HOW_OPTIONS, WHERE_OPTIONS } from "../core/types";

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
