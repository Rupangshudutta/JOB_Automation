/**
 * The fact store: one person's resume as structured, checked data.
 *
 * An AI may only sort the resume's text into these fields. `checkAgainstText` then proves, word for word, that
 * everything it returned is in the resume and that no bullet was lost. Contact details are read by code and
 * removed before any AI sees the text. Every later step (questions, tailoring, forms, emails) works from this.
 */
import { z } from "zod";

// ── the stored shape ─────────────────────────────────────────────────────────

const text = z.string().trim();
const optional = z.string().trim().nullable().default(null);

export const BulletSchema = z.object({ id: text.min(1), text: text.min(1) });
/** A block of bullets under one entry: one product at a job, or a whole project. */
export const GroupSchema = z.object({ id: text.min(1), name: optional, subtitle: optional, bullets: z.array(BulletSchema) });
export const EntrySchema = z.object({
  id: text.min(1),
  kind: z.enum(["job", "project"]),
  title: text.min(1),
  organization: optional,
  location: optional,
  dates: optional,
  /** Start as YYYY-MM, jobs only. */
  start: optional,
  groups: z.array(GroupSchema),
});
export const SkillGroupSchema = z.object({ category: text, skills: z.array(text.min(1)) });
export const EducationSchema = z.object({ degree: text, institution: text, location: optional, dates: optional });
export const ContactSchema = z.object({ name: text, location: optional, phone: optional, email: optional, links: z.array(z.string()).default([]) });
/**
 * A skill the resume does not show, answered by the person. `has: false` means "I have not used this". `learning` is not a claim
 * of having it, so none of the functions below count it as a fact.
 */
export const ConfirmedSkillSchema = z.object({ skill: text.min(1), has: z.boolean(), learning: z.boolean().optional(), detail: optional });

export const FactStoreSchema = z.object({
  contact: ContactSchema,
  headline: optional,
  summary: text,
  skillGroups: z.array(SkillGroupSchema),
  entries: z.array(EntrySchema),
  education: z.array(EducationSchema).default([]),
  certifications: z.array(text).default([]),
  confirmed: z.array(ConfirmedSkillSchema).default([]),
});

export type Bullet = z.infer<typeof BulletSchema>;
export type Group = z.infer<typeof GroupSchema>;
export type Entry = z.infer<typeof EntrySchema>;
export type Contact = z.infer<typeof ContactSchema>;
export type ConfirmedSkill = z.infer<typeof ConfirmedSkillSchema>;
export type FactStore = z.infer<typeof FactStoreSchema>;

export interface BulletSource {
  entry: Entry;
  group: Group;
  bullet: Bullet;
}

export function bulletSources(facts: FactStore): Map<string, BulletSource> {
  const sources = new Map<string, BulletSource>();
  for (const entry of facts.entries) for (const group of entry.groups) for (const bullet of group.bullets) sources.set(bullet.id, { entry, group, bullet });
  return sources;
}

const confirmedYes = (facts: FactStore): ConfirmedSkill[] => facts.confirmed.filter((item) => item.has);

export const allSkills = (facts: FactStore): string[] => [...facts.skillGroups.flatMap((group) => group.skills), ...confirmedYes(facts).map((item) => item.skill)];

/** Everything the person has written about themselves, one fact to a line. "Is this in my resume?" is asked of these lines. */
export function factLines(facts: FactStore): string[] {
  return [
    facts.headline,
    facts.summary,
    ...allSkills(facts),
    ...facts.certifications,
    ...facts.entries.flatMap((entry) => [
      entry.title,
      entry.organization,
      ...entry.groups.flatMap((group) => [group.name, group.subtitle, ...group.bullets.map((bullet) => bullet.text)]),
    ]),
    ...facts.education.map((item) => `${item.degree} ${item.institution}`),
    ...confirmedYes(facts).map((item) => item.detail),
  ].filter((line): line is string => Boolean(line?.trim()));
}

/** Where a skill is shown in use, not only listed. */
export function workLines(facts: FactStore): string[] {
  const details = confirmedYes(facts).flatMap((item) => (item.detail ? [item.detail] : []));
  return [facts.summary, ...[...bulletSources(facts).values()].map((source) => source.bullet.text), ...details];
}

// ── reading the resume's text ────────────────────────────────────────────────

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE_LIKE = /\+?\d[\d\s().-]{7,}\d/g;
const LINK = /(?:https?:\/\/|www\.|(?:[a-z]+\.)?linkedin\.com\/|github\.com\/)[^\s|,]+/gi;
const NOT_A_NAME = /\d|@|\/|\b(?:resume|curriculum|vitae|cv|profile|summary|objective|contact|developer|engineer|manager|designer|analyst|consultant|architect|administrator|specialist|accountant|nurse|teacher|assistant|officer|executive|intern|associate|director|technician|writer|editor|scientist|representative)\b/i;

/** Phone numbers have 10 digits or more, which keeps date ranges like "2021 - 2025" out. */
const phones = (source: string): string[] => (source.match(PHONE_LIKE) ?? []).filter((match) => match.replace(/\D/g, "").length >= 10);

/** The first line near the top that looks like a person's name, since some resumes open with "RESUME" or a job title. */
function nameLine(lines: string[]): string {
  const looksRight = (line: string): boolean => line.length <= 60 && !NOT_A_NAME.test(line) && line.split(/\s+/).length <= 5;
  return lines.slice(0, 6).find(looksRight) ?? lines[0]!;
}

export function parseContact(source: string): Contact {
  const lines = source.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) throw new Error("The resume has no text. It may be a scanned image.");
  const email = source.match(EMAIL)?.[0] ?? null;
  const phone = phones(source)[0] ?? null;
  const contactLine = lines.slice(0, 6).find((line) => (email && line.includes(email)) || (phone && line.includes(phone)));
  const place = contactLine?.split("|")[0]?.trim() ?? "";
  return {
    name: nameLine(lines),
    location: place && !place.includes("@") && !phones(place).length ? place : null,
    phone: phone?.replace(/\s+/g, " ") ?? null,
    email,
    links: [...new Set(source.match(LINK) ?? [])],
  };
}

/** Removes the name, email, phone and links, so no AI gets them. */
export function redact(source: string, contact: Contact): string {
  let result = source.replace(EMAIL, "[email]");
  for (const phone of phones(result)) result = result.replaceAll(phone, "[phone]");
  result = result.replace(LINK, "[link]");
  const name = contact.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return name.length < 3 ? result : result.replace(new RegExp(name, "gi"), "[name]");
}

/** Lowercase words with single spaces. Survives a PDF's line breaks, bullets, dashes and joined letters. */
export function normalize(source: string): string {
  return source
    .normalize("NFKC")
    .toLowerCase()
    // These signs are the whole difference between C, C++ and C#.
    .replace(/\bc\+\+/g, "cplusplus")
    .replace(/\b([cf])#/g, "$1sharp")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();
}

// ── what the AI returns, and the word-for-word check ─────────────────────────

const RawGroupSchema = z.object({ name: optional, subtitle: optional, bullets: z.array(text) });
export const RawResumeSchema = z.object({
  headline: optional,
  summary: text.default(""),
  skillGroups: z.array(SkillGroupSchema).default([]),
  entries: z.array(EntrySchema.omit({ id: true, groups: true }).extend({ groups: z.array(RawGroupSchema) })).default([]),
  education: z.array(EducationSchema).default([]),
  certifications: z.array(text).default([]),
});
export type RawResume = z.infer<typeof RawResumeSchema>;

export interface ImportProblem {
  /** "changed": the value is not in the resume word for word. "missing": a bullet of the resume is not in the result. */
  kind: "changed" | "missing";
  /** What it is, for example "bullet" or "skill". */
  what: string;
  /** Where in the result, for example "entries.0.groups.1.bullets.2", so that only this value has to be redone. */
  path: string;
  value: string;
}

/** What `redact` leaves behind. */
const PLACEHOLDER = /\[(?:name|email|phone|link)\]/g;
const BULLET_LINE = /^\s*[•●○◦▪■➢➤✓*–-]\s*(.{3,})$/u;
/** Words a PDF has split over two lines ("develop-ment") only match with the spaces taken out. Short values could match by luck. */
const MIN_SQUASHED = 12;

/** `source` is the text the AI was given, so with contact details already removed. */
export function checkAgainstText(raw: RawResume, source: string): ImportProblem[] {
  const spaced = ` ${normalize(source)} `;
  const squashed = spaced.replaceAll(" ", "");
  const problems: ImportProblem[] = [];
  const isThere = (value: string): boolean => {
    const wanted = normalize(value);
    const tight = wanted.replaceAll(" ", "");
    return !wanted || spaced.includes(` ${wanted} `) || (tight.length >= MIN_SQUASHED && squashed.includes(tight));
  };
  const check = (what: string, path: string, value: string | null): void => {
    if (value && !isThere(value)) problems.push({ kind: "changed", what, path, value });
  };

  check("headline", "headline", raw.headline);
  check("summary", "summary", raw.summary);
  raw.skillGroups.forEach((group, g) => group.skills.forEach((skill, s) => check("skill", `skillGroups.${g}.skills.${s}`, skill)));
  raw.entries.forEach((entry, e) => {
    check("title", `entries.${e}.title`, entry.title);
    check("organization", `entries.${e}.organization`, entry.organization);
    check("dates", `entries.${e}.dates`, entry.dates);
    entry.groups.forEach((group, g) => {
      check("group name", `entries.${e}.groups.${g}.name`, group.name);
      check("group subtitle", `entries.${e}.groups.${g}.subtitle`, group.subtitle);
      group.bullets.forEach((bullet, b) => check("bullet", `entries.${e}.groups.${g}.bullets.${b}`, bullet));
    });
  });
  raw.education.forEach((item, i) => {
    check("degree", `education.${i}.degree`, item.degree);
    check("institution", `education.${i}.institution`, item.institution);
  });
  raw.certifications.forEach((item, i) => check("certification", `certifications.${i}`, item));

  // Nothing lost: each bullet line of the resume must open some bullet, certification, skill group or school in the result.
  const kept = [
    ...raw.entries.flatMap((entry) => entry.groups.flatMap((group) => group.bullets)),
    ...raw.certifications,
    ...raw.skillGroups.map((group) => `${group.category} ${group.skills.join(" ")}`),
    ...raw.skillGroups.map((group) => group.skills.join(" ")),
    ...raw.education.map((item) => `${item.degree} ${item.institution}`),
    raw.summary,
  ].map((value) => normalize(value).replaceAll(" ", "")).join("\n");
  for (const line of source.split(/\r?\n/)) {
    const bullet = BULLET_LINE.exec(line)?.[1]?.replace(PLACEHOLDER, " ");
    const start = bullet ? normalize(bullet).replaceAll(" ", "").slice(0, 32) : "";
    if (start && !kept.includes(start)) problems.push({ kind: "missing", what: "bullet", path: "", value: bullet!.trim() });
  }
  return problems;
}

/** The problem as one sentence, for the AI's next round or for the person. */
export const describeProblem = (problem: ImportProblem): string =>
  problem.kind === "missing" ? `A bullet of the resume is missing: "${problem.value.slice(0, 80)}"` : `The ${problem.what} "${problem.value.slice(0, 80)}" is not in the resume word for word`;

const oneLine = (value: string): string => value.replace(/\s+/g, " ").trim();

/** Gives every entry, group and bullet a short id. Drafts point at these ids, so each line can be traced to the resume. */
export function toFactStore(raw: RawResume, contact: Contact): FactStore {
  return {
    contact,
    headline: raw.headline,
    summary: oneLine(raw.summary),
    skillGroups: raw.skillGroups,
    entries: raw.entries.map((entry, e) => {
      const id = `${entry.kind === "job" ? "j" : "p"}${e + 1}`;
      return {
        ...entry,
        id,
        groups: entry.groups.map((group, g) => ({
          ...group,
          id: `${id}g${g + 1}`,
          bullets: group.bullets.filter((bullet) => bullet.trim()).map((bullet, b) => ({ id: `${id}g${g + 1}b${b + 1}`, text: oneLine(bullet) })),
        })),
      };
    }),
    education: raw.education,
    certifications: raw.certifications,
    confirmed: [],
  };
}
