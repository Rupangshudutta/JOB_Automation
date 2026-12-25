/**
 * What kind of work a job title names. Skills alone cannot tell a Salesforce developer job from an account
 * executive who uses Salesforce every day, so the score also asks: is this your line of work at all?
 */
import { findSkills } from "./skills";

type Kind = "software" | "tech support" | "testing" | "data" | "product" | "other engineering" | "sales" | "marketing" | "people" | "finance" | "teaching" | "design" | "care";

/** In order: the first that fits wins, so "Sales Engineer" is sales and "Developer & Support Engineer" is software. */
const KINDS: readonly [Kind, RegExp][] = [
  ["sales", /\b(sales(?!\s*force)|account (executive|manager|director)|business develop(er|ment)|customer success|partnerships?)\b/i],
  ["marketing", /\b(marketing|marketer|seo|content (writer|creator|strategist)|copywriter|social media|brand|growth manager)\b/i],
  ["people", /\b(recruiter|recruitment|talent|human resources|hr)\b/i],
  ["finance", /\b(actuar\w*|accountant|accounting|accounts? (payable|receivable)|auditor|bookkeeper|tax|payroll|underwriter)\b/i],
  ["teaching", /\b(instructional|instructor|teacher|tutor|trainer|curriculum|lecturer)\b/i],
  ["care", /\b(nurse|physician|therapist|pharmacist|caregiver)\b/i],
  ["other engineering", /\b(mechanical|civil|electrical|chemical|structural|manufacturing|process) engineer/i],
  ["software", /\b(developer|programmer|sde|swe)\b/i],
  ["testing", /\b(qa|sdet|tester|testing|quality (analyst|assurance|engineer))\b/i],
  ["tech support", /\b(support|help ?desk|service desk|technician)\b/i],
  ["data", /\b(data|analytics|analyst|statistician|scientist)\b/i],
  ["product", /\b(product|project|program|delivery) (manager|owner|lead)\b|\bscrum master\b/i],
  ["design", /\b(designer|ux|ui)\b/i],
  ["software", /\b(engineer|engineering|architect|devops|sre|administrator|admin|builder|consultant|technical staff)\b/i],
];
/** People move between these with the same skills, so they are a step away, not another world. */
const TECH: ReadonlySet<Kind> = new Set<Kind>(["software", "tech support", "testing", "data", "product"]);

export const SAME_WORK = 1;
export const NEAR_WORK = 0.75;
export const OTHER_WORK = 0.35;

function kindOf(title: string): Kind | null {
  return KINDS.find(([, pattern]) => pattern.test(title))?.[0] ?? null;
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
