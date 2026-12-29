/**
 * The truth check: every rule about invented facts that code can prove.
 *
 * An empty list means the text claims nothing the person has not said about themselves. A draft with any
 * problem is never used, however well it scores: the problems go back to the AI, which writes it again.
 */
import { allSkills, bulletSources, factLines, type FactStore } from "./facts";
import type { TailorDraft } from "./draft";
import { KNOWN_TERMS, stem, words } from "./terms";

export const MAX_SUMMARY_CHARS = 450;
export const MAX_BULLET_CHARS = 330;

// ── numbers ──────────────────────────────────────────────────────────────────

const NUMBER = /(?<![\p{L}\d.,])\d+(?:[.,]\d+)*(?:\s?(?:%|percent\b)|[kmx]\b)?/giu;
const NUMBER_WORDS: Record<string, string> = {
  two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10", eleven: "11", twelve: "12",
  fifteen: "15", twenty: "20", thirty: "30", forty: "40", fifty: "50", hundred: "100", thousand: "1000", million: "1000000",
};

/** The numbers in a text, written one way: "1,200", "1.2k" and "1200" are one number, and "12%" is not the same as "12". */
export function numbersIn(text: string): Set<string> {
  const found = new Set<string>();
  for (const [match] of text.matchAll(NUMBER)) {
    const percent = /%|percent/i.test(match);
    const unit = /[kmx]$/i.exec(match)?.[0].toLowerCase();
    const value = Number(match.replace(/[^\d.,]/g, "").replace(/,/g, ""));
    if (Number.isNaN(value)) found.add(match.trim()); // "1.2.3", a version: compared as written
    else found.add(`${unit === "k" ? value * 1000 : unit === "m" ? value * 1_000_000 : value}${percent ? "%" : unit === "x" ? "x" : ""}`);
  }
  for (const word of words(text)) if (word in NUMBER_WORDS) found.add(NUMBER_WORDS[word]!);
  return found;
}

const newNumbers = (text: string, known: string): string[] => {
  const allowed = numbersIn(known);
  return [...numbersIn(text)].filter((number) => !allowed.has(number)).sort();
};

// ── years of experience ──────────────────────────────────────────────────────

const COUNT = `\\d+|${Object.keys(NUMBER_WORDS).join("|")}`;
const YEARS_CLAIM = new RegExp(`\\b(${COUNT})\\s*\\+?\\s*(?:years?|yrs?)\\b`, "gi");

const yearsClaimed = (text: string): number[] => [...text.matchAll(YEARS_CLAIM)].map((match) => Number(NUMBER_WORDS[match[1]!.toLowerCase()] ?? match[1]));

/** Whole years since the first job, or what the resume itself says, whichever is more. At least 1. */
export function experienceYears(facts: FactStore, today: Date): number {
  const starts = facts.entries.flatMap((entry) => (entry.kind === "job" && /^\d{4}-\d{2}$/.test(entry.start ?? "") ? [entry.start!] : [])).sort();
  const [year, month] = (starts[0] ?? "").split("-").map(Number);
  const months = year && month ? (today.getUTCFullYear() - year) * 12 + today.getUTCMonth() + 1 - month : 0;
  return Math.max(Math.floor(months / 12), ...yearsClaimed(facts.summary), 1);
}

// ── skills, tools and other names ────────────────────────────────────────────

/** Skills that are also everyday English. They count as a skill only when written with a capital. */
const EVERYDAY = new Set(["Excel", "Swift", "Spark", "Express", "Rust", "Dart", "Flask", "Rails", "Oracle", "Workday", "Agile"]);

/** Short names nearly every resume and posting uses. They name no particular tool. */
const COMMON_NAMES = new Set(
  ("api apis ui ux spa ms microsoft qa it hr pr id ids url pdf csv json xml faq kpi kpis sla slas roi b2b b2c saas crm erp poc mvp crud oop sdlc i " +
    "english monday tuesday wednesday thursday friday january february march april may june july august september october november december").split(" ").map(stem),
);

/** Words that look like a product, tool or organization: a capital inside, a digit, a sign, or a capital in the middle of a sentence. */
function namesIn(text: string): { name: string; certain: boolean }[] {
  const found: { name: string; certain: boolean }[] = [];
  for (const sentence of text.split(/(?<=[.!?:;])\s+|\n+/)) {
    [...sentence.matchAll(/[\p{L}\p{N}][\p{L}\p{M}\p{N}+#.]*/gu)].forEach(([match], index) => {
      const name = match.replace(/\.+$/, "");
      if (!/\p{L}/u.test(name) || /^\d+(?:st|nd|rd|th|[kmxs]|ms|hrs?)$/i.test(name)) return;
      const certain = /[\p{L}\p{N}]\p{Lu}|\p{L}\d|[+#]|\p{L}\.\p{L}/u.test(name);
      if (certain || (/^\p{Lu}/u.test(name) && index > 0)) found.push({ name, certain });
    });
  }
  return found;
}

/** Where `text` names one skill of the dictionary. "Express" is one, "express" is not. */
const mentions = ({ name, regex }: (typeof KNOWN_TERMS)[number], text: string): string[] =>
  (text.match(new RegExp(regex.source, "gi")) ?? []).filter((match) => !EVERYDAY.has(name) || match !== match.toLowerCase());

/** The skills and tools of the dictionary that `text` names. */
export const skillsNamed = (text: string): string[] => KNOWN_TERMS.filter((term) => mentions(term, text).length).map(({ name }) => name);

/**
 * Skills, tools and names in `text` that `known` does not have. Two passes:
 *   1. the skills dictionary, which knows every spelling, and
 *   2. any other word that looks like a name, so that a tool the dictionary has never heard of is caught too.
 * `posting` is the job's description. A word that it always writes as a name is one, wherever the draft puts it.
 */
export function unknownNames(text: string, known: string, posting = ""): string[] {
  const problems: string[] = [];
  let rest = text;
  for (const term of KNOWN_TERMS) {
    const { name, regex } = term;
    const all = new RegExp(regex.source, "gi");
    if (!mentions(term, text).length) continue;
    if (!regex.test(known)) problems.push(name);
    rest = rest.replace(all, (match) => (match === match.toLowerCase() && EVERYDAY.has(name) ? match : " , "));
  }

  // A resume that says "LWC" may also be described with the words of its full name.
  const fullNames = KNOWN_TERMS.filter(({ regex }) => regex.test(known)).map(({ name }) => name);
  const knownStems = new Set(words([known, ...fullNames].join(" ")).map(stem));
  const isNew = (word: string): boolean => !words(word).map(stem).every((part) => knownStems.has(part) || COMMON_NAMES.has(part));
  const extra = new Set(namesIn(rest).map(({ name }) => name).filter(isNew));
  if (posting) {
    const lowercase = new Set(posting.match(/(?<![\p{L}\p{N}])\p{Ll}[\p{L}\p{N}+#.]*/gu)?.map(stem) ?? []);
    const named = new Set(namesIn(posting).map(({ name }) => stem(name.toLowerCase())).filter((name) => !lowercase.has(name)));
    for (const [word] of rest.matchAll(/(?:^|[.!?:;]\s+)(\p{Lu}[\p{L}\p{N}+#]*)/gu)) {
      const name = word.replace(/^[^\p{L}]+/u, "");
      if (named.has(stem(name.toLowerCase())) && isNew(name)) extra.add(name);
    }
  }
  return [...problems, ...extra];
}

const CERTIFIED = /\bcertif(?:ied|ication|ications)\b/i;

const nameProblem = (where: string, name: string): string => `${where} mentions ${name}, which is not in your resume`;

/**
 * Free text (a summary, an answer, an email) may only name skills, numbers and years that the person's own facts support.
 * `allowed` is extra text the writer may quote, such as the job title and the company in an email.
 */
export function unsupportedClaims(where: string, text: string, facts: FactStore, options: { today?: Date; allowed?: string; posting?: string } = {}): string[] {
  const known = [...factLines(facts), options.allowed ?? ""].join("\n");
  const most = experienceYears(facts, options.today ?? new Date());
  return [
    ...unknownNames(text, known, options.posting).map((name) => nameProblem(where, name)),
    ...(CERTIFIED.test(text) && !facts.certifications.length && !CERTIFIED.test(known) ? [`${where} claims a certification, and your resume has none`] : []),
    ...newNumbers(text, known).map((number) => `${where} has the number ${number}, which is not in your resume`),
    ...yearsClaimed(text).filter((claim) => claim > most).map((claim) => `${where} claims ${claim} years of experience; your resume shows about ${most}`),
  ];
}

/** Every rule for a tailored resume. Returns the problems; none means the draft may be scored and used. */
export function checkDraft(draft: TailorDraft, facts: FactStore, options: { today?: Date; posting?: string } = {}): string[] {
  const problems: string[] = [];
  const sources = bulletSources(facts);
  const entries = new Map(facts.entries.map((entry) => [entry.id, entry]));
  const known = factLines(facts).join("\n");

  if (!draft.summary) problems.push("the summary is empty");
  if (draft.summary.length > MAX_SUMMARY_CHARS) problems.push(`the summary is longer than ${MAX_SUMMARY_CHARS} characters`);
  problems.push(...unsupportedClaims("the summary", draft.summary, facts, options));

  const used = new Set<string>();
  const kept = new Map<string, number>();
  for (const { entryId, bullets } of draft.entries) {
    if (!entries.has(entryId)) {
      problems.push(`entry ${entryId} does not exist in your resume`);
      continue;
    }
    if (kept.has(entryId)) problems.push(`entry ${entryId} is in the draft twice`);
    for (const { sourceId, text } of bullets) {
      const where = `bullet ${sourceId}`;
      const source = sources.get(sourceId);
      if (source?.entry.id !== entryId) {
        problems.push(`${where} does not point at a bullet of entry ${entryId}`);
        continue;
      }
      if (used.has(sourceId)) problems.push(`${where} is used twice`);
      used.add(sourceId);
      kept.set(entryId, (kept.get(entryId) ?? 0) + 1);
      if (!text) problems.push(`${where} is empty`);
      if (text.length > MAX_BULLET_CHARS) problems.push(`${where} is longer than ${MAX_BULLET_CHARS} characters`);
      const numbers = newNumbers(text, source.bullet.text);
      if (numbers.length) problems.push(`${where} has ${numbers.join(", ")}, which its own line in your resume does not have`);
      problems.push(...unknownNames(text, known, options.posting).map((name) => nameProblem(where, name)));
      if (CERTIFIED.test(text) && !CERTIFIED.test(source.bullet.text)) problems.push(`${where} claims a certification that its own line does not have`);
    }
  }

  for (const entry of facts.entries) {
    const hasBullets = entry.groups.some((group) => group.bullets.length);
    if (entry.kind === "job" && hasBullets && !kept.get(entry.id)) problems.push(`the job "${entry.title}" at ${entry.organization ?? "its employer"} was left out; jobs cannot be hidden`);
  }

  const skills = new Set(allSkills(facts).map((skill) => skill.toLowerCase()));
  for (const skill of draft.skillsFirst) if (!skills.has(skill.toLowerCase())) problems.push(`skill "${skill}" is not in your skills list`);
  return problems;
}
