/**
 * What kind of work a job title names. Skills alone cannot tell a Salesforce developer job from an account
 * executive who uses Salesforce every day, so the score also asks: is this your line of work at all?
 * The job word decides, never the product or the team: "Software Engineer, Payroll" writes software.
 */
import { findSkills } from "./skills";

type Kind =
  | "software" | "tech support" | "testing" | "data" | "product" // tech
  | "other engineering" | "sales" | "customers" | "marketing" | "people" | "finance" | "teaching" | "design" | "care";
type Rule = readonly [Kind, string];

/** Product names that hold a word from another field. A Sales Cloud developer does not sell. */
const PRODUCTS = /\b(sales|service|marketing|commerce|experience|revenue|data|education|health|financial services)\s+cloud\b/gi;
/** One field whose name would be cut at its "and". */
const LEARNING = /\blearning (?:and|&) development\b/gi;
/** What follows these is the product, team or place, not the job: "Software Engineer, Payroll", "Developer - Sales Cloud". */
const PARTS = /\s[-–—]\s|[–—,|(:;/&]|\s(?:and|for|at)\s/i;

/** The words that say what a manager, executive or specialist works on. In order: the first that fits wins. */
const FIELDS: readonly Rule[] = [
  ["product", "developer (?:relations|advocate|evangelist|experience)|(?:product|project|program|delivery) (?:manager|owner|lead|director)|scrum master|product owner"],
  ["customers", "customer (?:success|support|service|care|experience)|client (?:success|services?)"],
  ["sales", "sales|pre-?sales|account (?:executive|manager|director)|business development|partnerships?"],
  ["marketing", "marketing|seo|content|copywriter|social media|brand|growth|communications"],
  ["people", "recruit\\w*|talent|human resources|hr|people operations"],
  ["finance", "actuar\\w*|account(?:s|ing) ?\\w*|audit\\w*|tax|payroll|underwrit\\w*|financ\\w*|bookkeep\\w*"],
  ["teaching", "instructional|curriculum|training|teaching|(?<!machine )(?<!deep )learning"],
  ["testing", "qa|quality|test(?:ing)?"],
  ["tech support", "support|help ?desk|service desk"],
  ["software", "engineering|software|developer|development|devops|programmer|tech(?:nical)? (?:lead|staff)|platform|infrastructure"],
  ["data", "data|analytics|machine learning"],
  ["design", "design|ux|ui"],
];

/** Words that name the job by themselves, unless the word right before them changes it ("Sales Engineer"). */
const ROLES: readonly { noun: string; kind: Kind | null; unless?: readonly Rule[] }[] = [
  { noun: "engineer|sre", kind: "software", unless: [
    ["sales", "(?:pre-?)?sales(?: solutions?)?"], ["testing", "(?:qa|quality|test|testing)(?: automation| assurance| control)?"],
    ["tech support", "support|help ?desk|customer success|customer"], ["data", "data|analytics"],
    ["other engineering", "mechanical|civil|electrical|chemical|structural|manufacturing|process|industrial|field service"],
  ] },
  { noun: "developer|programmer|devops|sde|swe|builder", kind: "software", unless: [["sales", "business"], ["teaching", "curriculum|course|content|training|instructional"]] },
  { noun: "architect", kind: "software", unless: [["other engineering", "landscape|interior|building"]] },
  { noun: "tester|sdet", kind: "testing" },
  { noun: "technician", kind: "tech support" },
  { noun: "scientist|statistician", kind: "data" },
  { noun: "designer", kind: "design", unless: [["teaching", "instructional|curriculum|learning"]] },
  { noun: "recruiter|sourcer", kind: "people" },
  { noun: "marketer|copywriter", kind: "marketing" },
  { noun: "accountant|auditor|bookkeeper|underwriter|actuary", kind: "finance" },
  { noun: "teacher|tutor|trainer|instructor|lecturer", kind: "teaching" },
  { noun: "nurse|physician|therapist|pharmacist|caregiver", kind: "care" },
  // These say how someone works, not on what. Only the word right before them counts: "Tax Consultant", "Payroll Administrator".
  { noun: "consultant|administrator|admin", kind: null, unless: [["software", "systems?|database|network|cloud|technical|solutions?|software|it"], ...FIELDS] },
];
/** For these the field can stand anywhere: "Director of Sales", "Manager, Marketing". */
const ANY_FIELD = /\b(analyst|manager|director|head|vp|president|chief|officer|executive|representative|specialist|associate|coordinator|partner|advis[oe]r|assistant|owner|advocate|evangelist|strategist|writer)s?\b/gi;

const FIELD_PATTERNS = FIELDS.map(([kind, words]) => [kind, new RegExp(`\\b(?:${words})\\b`, "i")] as const);
const ROLE_PATTERNS = ROLES.map(({ noun, kind, unless = [] }) => ({
  pattern: new RegExp(`\\b(?:${noun})s?\\b`, "gi"),
  kind,
  unless: unless.map(([other, words]) => [other, new RegExp(`\\b(?:${words})[\\s-]*$`, "i")] as const),
}));
/** People move between these with the same skills, so they are a step away, not another world. */
const TECH: ReadonlySet<Kind> = new Set<Kind>(["software", "tech support", "testing", "data", "product"]);

export const SAME_WORK = 1;
export const NEAR_WORK = 0.75;
export const OTHER_WORK = 0.35;

const fieldOf = (text: string): Kind | null => FIELD_PATTERNS.find(([, pattern]) => pattern.test(text))?.[0] ?? null;

/**
 * The kind of work a title names, or null when it does not say. English puts the job last in its phrase, so this
 * takes the first part of the title that holds a job word, and the last job word in it.
 */
function kindOf(rawTitle: string): Kind | null {
  const title = rawTitle.replace(PRODUCTS, " ").replace(LEARNING, "training");
  for (const part of title.split(PARTS)) {
    let at = -1;
    let kind: Kind | null = null;
    for (const role of ROLE_PATTERNS) {
      for (const match of part.matchAll(role.pattern)) {
        if (match.index <= at) continue;
        at = match.index;
        kind = role.unless.find(([, pattern]) => pattern.test(part.slice(0, at)))?.[0] ?? role.kind;
      }
    }
    for (const match of part.matchAll(ANY_FIELD)) {
      if (match.index <= at) continue;
      at = match.index;
      kind = fieldOf(part) ?? fieldOf(title) ?? (match[1]!.toLowerCase() === "analyst" ? "data" : null);
    }
    if (at >= 0) return kind;
  }
  return fieldOf(title);
}

/**
 * How close a job's line of work is to the closest wanted role. The whole score is multiplied by it.
 * A title we cannot place counts as yours when it shares a word with a wanted role, or names a skill you have.
 */
export function workFit(jobTitle: string, wanted: readonly string[], titleMatch: number, have: ReadonlySet<string>): number {
  if (wanted.length === 0) return SAME_WORK;
  const job = kindOf(jobTitle);
  let best = 0;
  for (const role of wanted) {
    const mine = kindOf(role);
    if (job === null || mine === null) best = Math.max(best, titleMatch > 0 || findSkills(jobTitle).some((slug) => have.has(slug)) ? SAME_WORK : OTHER_WORK);
    else if (job === mine) best = SAME_WORK;
    else best = Math.max(best, TECH.has(job) && TECH.has(mine) ? NEAR_WORK : OTHER_WORK);
  }
  return best;
}
