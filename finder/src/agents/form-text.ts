/** The few things about forms that the browser extension needs too. Kept apart, so that it stays small enough to read. */

export const FORM_SITES = { greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby" } as const;
export type FormSite = keyof typeof FORM_SITES;

/** The question as a person reads it: one line, without the marks for "required". */
export const cleanLabel = (label: string): string => label.normalize("NFKC").replace(/✱/g, " ").replace(/\s+/g, " ").trim().replace(/\s*\*+$/, "").trim();

/** The value of a file field that wants the resume. */
export const RESUME_VALUE = "resume";

/** Sites that forbid tools of any kind on their pages, or in a person's account there. The extension stays off them. */
const BY_HAND: readonly (readonly [RegExp, string])[] = [
  [/(^|\.)linkedin\.com$/, "LinkedIn"],
  [/(^|\.)naukri(?:gulf)?\.com$/, "Naukri"],
];
export function byHandSite(address: string): string | null {
  try {
    const { hostname } = new URL(address);
    return BY_HAND.find(([host]) => host.test(hostname))?.[1] ?? null;
  } catch {
    return null;
  }
}
