/**
 * The rules that decide, field by field, what Nana may fill in an application form on its own.
 *
 * Plain code, with no browser and no AI:
 *   - contact details come from the resume the person checked;
 *   - other answers come from what the person answered before, matched by the exact question;
 *   - sensitive answers (salary, notice, visa, health...) and old ones are offered again, never used silently;
 *   - a choice is only ever set to one of the form's own options;
 *   - tick boxes are always left for the person, because they usually give consent.
 */
import { z } from "zod";
import type { FactStore } from "./facts";
import { cleanLabel, RESUME_VALUE, type FormSite } from "./form-text";
import { meaning } from "./terms";

export const FIELD_KINDS = ["text", "textarea", "select", "radio", "checkboxes", "checkbox", "yesno", "combobox", "autocomplete", "file"] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];
const CHOICES: ReadonlySet<FieldKind> = new Set(["select", "radio", "checkboxes", "yesno", "combobox"]);

/** One question on an employer's form, as the extension reads it from the page. The page is a stranger's, so it is checked. */
export const FormFieldSchema = z.object({
  /** Where the field is on the page now. It changes when the page is read again; the question does not. */
  index: z.number().int().min(0),
  label: z.string().min(1).max(1000),
  kind: z.enum(FIELD_KINDS),
  required: z.boolean(),
  options: z.array(z.string().max(300)).max(400),
  /** Something is in it already, from the site or from the person. Nana does not write over that. */
  has: z.boolean().optional(),
});
export type FormField = z.infer<typeof FormFieldSchema>;

// ── which form is it? ────────────────────────────────────────────────────────

/** The address of the form itself, or null when Nana cannot fill that site. */
export function detectForm(address: string): { site: FormSite; url: string } | null {
  let url: URL;
  try {
    url = new URL(address.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  const parts = url.pathname.split("/").filter(Boolean);
  if (/(^|\.)greenhouse\.io$/.test(url.hostname) && (parts.includes("jobs") || parts.includes("job_app"))) return { site: "greenhouse", url: url.href };
  if (/^jobs(\.eu)?\.lever\.co$/.test(url.hostname) && parts.length >= 2) return { site: "lever", url: `${url.origin}/${parts[0]}/${parts[1]}/apply` };
  if (url.hostname === "jobs.ashbyhq.com" && parts.length >= 2) return { site: "ashby", url: `${url.origin}/${parts[0]}/${parts[1]}/application${url.search}` };
  return null;
}

// ── questions ────────────────────────────────────────────────────────────────

const plain = (text: string): string => cleanLabel(text).toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
/** The same for every way of writing one question. */
export const questionKey = (label: string): string => plain(label).slice(0, 300);
export const companyKey = (company: string): string => plain(company).slice(0, 80);

const SENSITIVE =
  /salary|\bctc\b|compensation|\bpay\b|expected|notice|visa|sponsor|work (?:permit|authori[sz])|authori[sz]ed to work|relocat|disab|gender|\brace\b|ethnic|hispanic|latin|veteran|sexual|transgender|pronoun|religio|caste|marital|date of birth|\bage\b|criminal|convict|background check/i;
/** Numbers that open an account or prove who someone is. They are typed on the form itself, and never go through Nana. */
const SECRET = /aadhaa?r|\bpan (?:card|number|no)\b|passport (?:number|no)|social security|\bssn\b|national id|tax(?:payer)? id|driv(?:er'?s?|ing) licen[cs]e (?:number|no)|bank account|account number|\biban\b|\bifsc\b|card number|\bcvv\b|password|one.?time (?:code|password)|\botp\b/i;
const GOES_STALE = /current (?:ctc|salary|compensation)|notice period|serving (?:your )?notice|currently employed|start date|available to start|availability|last working day|earliest/i;
const ABOUT_THE_COMPANY = /\bwhy\b.*\b(?:us|join|company|work (?:here|at|for)|interest|role|position|apply)|cover letter/i;
const DAY_MS = 86_400_000;
const STALE_AFTER_DAYS = 30;

export const isSensitive = (label: string): boolean => SENSITIVE.test(cleanLabel(label));
/** True when an answer only makes sense for this one employer. */
export const isForCompany = (label: string, company: string): boolean =>
  ABOUT_THE_COMPANY.test(cleanLabel(label)) || (companyKey(company).length > 0 && plain(label).includes(companyKey(company)));

// ── what the resume knows ────────────────────────────────────────────────────

const PROFILE_RULES = {
  first_name: /^(?:legal )?(?:first|given) name$/i,
  last_name: /^(?:legal )?(?:last|family|sur) ?name$/i,
  full_name: /^(?:your |full |legal |candidate |applicant )*name$|^first (?:and|&) last name$|^name \(first and last\)$/i,
  email: /^(?:your )?e-?mail(?: address| id)?$/i,
  phone: /^(?:your )?(?:mobile |cell |contact )?(?:phone|mobile|telephone|contact)(?: number| no\.?)?$/i,
  linkedin: /linkedin/i,
  github: /github/i,
  website: /^(?:personal )?(?:website|portfolio|blog)(?: url| link)?$|^other website$/i,
  location: /^(?:current )?(?:location|city)(?: \(city\))?$|^where are you (?:currently )?(?:located|based)$/i,
  country: /^country(?: of residence)?$|country (?:of|in which you are|where you) (?:residence|located|live|reside)|current country of residence/i,
  current_company: /^(?:current|present|most recent) (?:company|employer|organi[sz]ation)$/i,
  current_title: /^(?:current|present) (?:job )?(?:title|role|position)$/i,
} as const;
export type ProfileKey = keyof typeof PROFILE_RULES;

export function profileKey(label: string): ProfileKey | null {
  const text = cleanLabel(label).replace(/[?:\s]+$/, "");
  if (/prefer/i.test(text)) return null; // "the name you'd prefer us to use" is not the name on the resume
  return (Object.keys(PROFILE_RULES) as ProfileKey[]).find((key) => PROFILE_RULES[key].test(text)) ?? null;
}

const hostOf = (link: string): string => {
  try {
    return new URL(link.includes("://") ? link : `https://${link}`).hostname;
  } catch {
    return "";
  }
};

export function profileValues({ contact, entries }: Pick<FactStore, "contact" | "entries">): Partial<Record<ProfileKey, string>> {
  const names = contact.name.split(/\s+/).filter(Boolean);
  const link = (site: RegExp): string | undefined => contact.links.find((item) => site.test(hostOf(item)));
  const current = entries.find((entry) => entry.kind === "job");
  const isCurrent = Boolean(current?.organization && /present|current|now/i.test(current.dates ?? ""));
  const values: Partial<Record<ProfileKey, string | null | undefined>> = {
    full_name: contact.name,
    first_name: names.length > 1 ? names.slice(0, -1).join(" ") : null,
    last_name: names.length > 1 ? names.at(-1) : null,
    email: contact.email,
    phone: contact.phone,
    location: contact.location,
    country: contact.location?.includes(",") ? contact.location.split(",").at(-1)!.trim() : null,
    linkedin: link(/(^|\.)linkedin\.com$/),
    github: link(/(^|\.)github\.com$/),
    website: contact.links.find((item) => hostOf(item) && !/(^|\.)(linkedin|github)\.com$/.test(hostOf(item))),
    current_company: isCurrent ? current!.organization : null,
    current_title: isCurrent ? current!.title : null,
  };
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value)) as Partial<Record<ProfileKey, string>>;
}

// ── a form's own options ─────────────────────────────────────────────────────

/** The option that says the same as `answer`, or null. Never a near guess. */
function matchOption(answer: string, options: readonly string[]): string | null {
  const hits = options.filter((option) => plain(option) === plain(answer));
  return hits.length === 1 ? hits[0]! : null;
}

/** What to put in this field for this answer, or null when the form does not offer it. Several ticks are one a line. */
export function matchChoice(field: Pick<FormField, "kind" | "options">, answer: string): string | null {
  if (!CHOICES.has(field.kind) || !field.options.length) return answer;
  if (field.kind !== "checkboxes") return matchOption(answer, field.options);
  const picked = answer.split("\n").filter((part) => part.trim()).map((part) => matchOption(part, field.options));
  return picked.length && picked.every((part) => part !== null) ? picked.join("\n") : null;
}

// ── the decision ─────────────────────────────────────────────────────────────

/** An answer the person gave on an earlier form. */
export const SavedAnswerSchema = z.object({
  key: z.string().min(1).max(300),
  /** Empty for an answer that is good for every employer. */
  company: z.string().max(80),
  question: z.string().min(1).max(1000),
  answer: z.string().min(1).max(4000),
});
export type SavedAnswer = z.infer<typeof SavedAnswerSchema> & { updatedAt: number };

export interface Decision {
  /** "leave": it needs the person on the page itself. "blank": optional, and nothing is known. */
  action: "fill" | "ask" | "blank" | "leave";
  value: string | null;
  /** Where the value came from, or why there is none. */
  reason: string;
  /** For "ask": what the answer probably is. */
  suggestion: string | null;
}

const RESUME_FILE = /resume|résumé|\bcv\b|curriculum/i;

export interface Known {
  profile: Partial<Record<ProfileKey, string>>;
  saved: readonly SavedAnswer[];
  company: string;
  /** The person's answers for this application, by question. */
  confirmed: ReadonlyMap<string, string>;
  now: number;
}

export function decide(field: FormField, known: Known): Decision {
  const fill = (value: string, reason: string): Decision => ({ action: "fill", value, reason, suggestion: null });
  const ask = (reason: string, suggestion: string | null = null): Decision => ({ action: "ask", value: null, reason, suggestion });
  const unknown = (reason: string, action: "ask" | "leave" = "ask"): Decision => (field.required ? { action, value: null, reason, suggestion: null } : { action: "blank", value: null, reason, suggestion: null });

  if (field.kind === "file") return RESUME_FILE.test(field.label) ? fill(RESUME_VALUE, "the resume you approved") : unknown("Nana has no file for this.", "leave");
  if (field.kind === "checkbox") return { action: "leave", value: null, reason: "A tick box, usually to agree to something. Tick it yourself if you agree.", suggestion: null };
  if (SECRET.test(cleanLabel(field.label))) return { action: "leave", value: null, reason: "An ID, bank or sign-in detail. Type it on the form yourself, only if you trust the site.", suggestion: null };

  const key = questionKey(field.label);
  const confirmed = known.confirmed.get(key);
  if (confirmed !== undefined) {
    const value = matchChoice(field, confirmed);
    return value === null ? ask(`Your answer "${confirmed}" is not one of this form's options.`) : fill(value, "your answer for this job");
  }

  const detail = profileKey(field.label);
  const fromProfile = detail && known.profile[detail] ? matchChoice(field, known.profile[detail]) : null;
  if (fromProfile) return fill(fromProfile, "your resume");

  const company = companyKey(known.company);
  const saved = known.saved.find((item) => item.key === key && item.company === company) ?? known.saved.find((item) => item.key === key && !item.company);
  if (saved) {
    const value = matchChoice(field, saved.answer);
    if (value === null) return ask(`Your saved answer "${saved.answer}" is not one of this form's options.`);
    if (GOES_STALE.test(field.label) && known.now - saved.updatedAt > STALE_AFTER_DAYS * DAY_MS) return ask("Your saved answer is more than a month old. Is it still right?", value);
    if (isSensitive(field.label)) return ask("This is a personal question, so Nana checks with you each time.", value);
    return fill(value, "your saved answer");
  }
  const stated = detail && known.profile[detail];
  return unknown(stated ? `"${stated}" from your resume is not one of this form's options.` : detail ? "Your resume does not say this." : "A new question.");
}

// ── nearly the same question ─────────────────────────────────────────────────

const SIMILAR = 0.6;

/** The answer to an earlier question that shares most of its meaningful words with this one. To be checked, never used as it is. */
export function similarAnswer(question: string, saved: readonly SavedAnswer[]): SavedAnswer | null {
  const words = new Set(meaning(question));
  let best: SavedAnswer | null = null;
  let most = SIMILAR;
  for (const item of saved) {
    if (item.company) continue;
    const other = new Set(meaning(item.question));
    const both = [...words].filter((word) => other.has(word)).length;
    const overlap = both / (new Set([...words, ...other]).size || 1);
    if (overlap >= most) [most, best] = [overlap, item];
  }
  return best;
}
