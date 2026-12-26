/** The few things about forms that the browser extension needs too. Kept apart, so that it stays small enough to read. */

export const FORM_SITES = { greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby" } as const;
export type FormSite = keyof typeof FORM_SITES;

/** The question as a person reads it: one line, without the marks for "required". */
export const cleanLabel = (label: string): string => label.normalize("NFKC").replace(/✱/g, " ").replace(/\s+/g, " ").trim().replace(/\s*\*+$/, "").trim();

/** The value of a file field that wants the resume. */
export const RESUME_VALUE = "resume";
