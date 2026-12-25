/**
 * One opening, one result. The same job often appears several times: once per city, and once per site that
 * copies it. Two postings are the same opening when the company and the title say the same thing once places,
 * work modes and company endings (Inc, Pvt Ltd) are taken out. Seniority words stay, so "Senior Engineer"
 * and "Engineer" are two jobs.
 */
import { withoutPlaces } from "./classify";
import type { JobMatch, JobRecord } from "./types";

const COMPANY_ENDINGS = /\b(inc|llc|ltd|limited|pvt|private|corp|corporation|gmbh|plc|co)\b/g;
/** The employer's own board: the original posting, and the one whose form Nana can fill. */
const OWN_BOARDS = new Set(["greenhouse", "lever", "ashby"]);

const words = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu, " ").trim();

export function openingKey(job: Pick<JobRecord, "company" | "title">): string {
  const company = words(job.company).replace(COMPANY_ENDINGS, "").replace(/\s+/g, "");
  return `${company}|${words(withoutPlaces(job.title)) || words(job.title)}`;
}

/** Keeps the best copy of each opening, in the order given, and lists the other places it is open in. */
export function dropRepeats(matches: readonly JobMatch[]): JobMatch[] {
  const groups = new Map<string, JobMatch[]>();
  for (const match of matches) {
    const key = openingKey(match.job);
    const group = groups.get(key);
    if (group) group.push(match);
    else groups.set(key, [match]);
  }
  return [...groups.values()].map((group) => {
    const kept = group.find((match) => OWN_BOARDS.has(match.job.source)) ?? group[0]!;
    const elsewhere = [...new Set(group.map((match) => match.job.location).filter((place): place is string => !!place && place !== kept.job.location))];
    return elsewhere.length ? { ...kept, alsoIn: elsewhere.slice(0, 6) } : kept;
  });
}
