/**
 * Words, skills and tools: how Nana decides that two texts name the same thing.
 *
 * Built on the site's skills dictionary (core/skills.ts), so "LWC" in a resume and "Lightning Web Components"
 * in a posting are one skill here too. Everything in this file is plain code: the same input always gives
 * the same answer, and no AI is asked.
 */
import { SKILLS } from "../core/skills";

/** Shorter spellings that are too loose for the job index but fine for one resume. */
const ALIASES: Record<string, string[]> = { javascript: ["(?<!\\.)js"], typescript: ["(?<!\\.)ts"] };

/** Tools the dictionary does not index, which a resume must not claim unless the person has them. */
const EXTRA_TOOLS: readonly [string, string][] = [
  // Salesforce's own CPQ package is not the same as working on any other CPQ product.
  ["Salesforce CPQ (SBQQ) package", "sbqq|steelbrick|salesforce cpq (?:managed )?package|cpq managed package"],
  ["OmniStudio", "omnistudio|omniscript"], ["Vlocity", "vlocity"], ["Heroku", "heroku"], ["Commerce Cloud", "commerce cloud"],
  ["Field Service", "field service lightning|salesforce field service"], ["Copado", "copado"], ["Gearset", "gearset"],
  ["SAP", "sap"], ["NetSuite", "netsuite"], ["ServiceNow", "servicenow"], ["Workday", "workday"], ["Jira", "jira"], ["Oracle", "oracle"],
];

interface KnownTerm {
  name: string;
  regex: RegExp;
}

const edge = (pattern: string): RegExp => new RegExp(`(?<![\\w#+])(?:${pattern})(?![\\w#+])`, "i");

export const KNOWN_TERMS: readonly KnownTerm[] = [
  ...SKILLS.map((skill) => ({ name: skill.name, regex: edge([...skill.patterns, ...(ALIASES[skill.slug] ?? [])].join("|")) })),
  ...EXTRA_TOOLS.map(([name, pattern]) => ({ name, regex: edge(pattern) })),
];

/** Words that carry no skill of their own: "Apex development" is about Apex. */
const FILLER = new Set(
  ("a an and or of the with in to for on using based related experience development developer engineering engineer skills skill " +
    "tools tool services service systems system methodologies methodology practices practice processes process design designing " +
    "knowledge principles concepts technologies technology frameworks framework platforms platform solutions solution " +
    "applications application best strong modern advanced software").split(" "),
);

export const isFiller = (word: string): boolean => FILLER.has(word);

/** Lowercase words. Letters of any language, and the signs in "C++", "C#" and "Node.js". */
export function words(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}+#.]*/gu) ?? []).map((word) => word.replace(/\.+$/, ""));
}

const ENDINGS = ["ful", "ing", "ies", "ed", "es", "s"];

/** "pipelines" and "pipeline", "testing" and "tested": one form for each. Rough on purpose, and only ever compared with itself. */
export function stem(word: string): string {
  let result = word;
  for (const ending of ENDINGS) {
    if (result.endsWith(ending) && result.length - ending.length >= 3) {
      result = result.slice(0, -ending.length) + (ending === "ies" ? "y" : "");
      break;
    }
  }
  return result.length > 4 && result.endsWith("e") ? result.slice(0, -1) : result;
}

/** The stems of the words that carry meaning. */
export const meaning = (text: string): string[] => words(text).filter((word) => !isFiller(word)).map(stem);

/** The same skill however it is written, so the person is asked about each one only once. */
export const skillKey = (term: string): string => meaning(term).join(" ") || words(term).join(" ");

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const fullMatch = (regex: RegExp, text: string): boolean => regex.exec(text)?.[0].length === text.length;

/** The known skill or tool that this term names in full, or undefined. */
export function knownTerm(term: string): KnownTerm | undefined {
  const text = term.trim();
  return KNOWN_TERMS.find((known) => known.name.toLowerCase() === text.toLowerCase() || fullMatch(known.regex, text));
}

/** One name per skill: "Lightning Web Components" and "LWC" give the same one. */
export const canonicalTerm = (term: string): string => knownTerm(term)?.name.toLowerCase() ?? skillKey(term);

/** Finds a term in a text. Known skills also match their other spellings; the rest match as written, whatever joins the words. */
export function termPattern(term: string): RegExp {
  const known = knownTerm(term);
  if (known) return known.regex;
  const parts = term.trim().split(/[\s/-]+/).filter(Boolean).map(escape);
  return new RegExp(`(?<![\\p{L}\\p{N}_])${parts.join("[\\s/-]*")}(?![\\p{L}\\p{N}_])`, "iu");
}

export const shows = (term: string, text: string): boolean => termPattern(term).test(text);

/**
 * True when one line of the person's own facts says the same thing. A named tool must be named. For a phrase, every
 * word that carries meaning must be in the same line: "RESTful services" is supported by "Built REST APIs".
 */
export function supports(term: string, lines: readonly string[]): boolean {
  const pattern = termPattern(term);
  if (lines.some((line) => pattern.test(line))) return true;
  const wanted = new Set(meaning(term));
  if (knownTerm(term) || wanted.size === 0) return false;
  return lines.some((line) => {
    const found = new Set(words(line).map(stem));
    return [...wanted].every((word) => found.has(word));
  });
}
