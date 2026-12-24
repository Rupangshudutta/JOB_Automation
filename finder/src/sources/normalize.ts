/** RawPosting -> JobRecord: the facts we store once, for every visitor. */
import { classifyPlace } from "../core/classify";
import { findSkills } from "../core/skills";
import { canonicalUrl, htmlToText, parseExperienceMin, sha256Hex } from "../core/text";
import type { JobRecord } from "../core/types";
import type { RawPosting } from "./types";

export const MAX_DESCRIPTION_CHARS = 6000;

export async function normalizePosting(raw: RawPosting): Promise<JobRecord> {
  const url = canonicalUrl(raw.url);
  const description = htmlToText(raw.descriptionHtml, MAX_DESCRIPTION_CHARS);
  const place = classifyPlace({
    location: raw.location,
    restrictions: raw.restrictions ?? [],
    statedMode: raw.statedMode ?? null,
    sourceCountry: raw.sourceCountry ?? null,
    title: raw.title,
  });
  return {
    id: (await sha256Hex(url)).slice(0, 32),
    source: raw.source,
    url,
    applyUrl: raw.applyUrl || raw.url,
    title: raw.title,
    company: raw.company,
    location: raw.location,
    ...place,
    skills: findSkills(`${raw.title}\n${description}`),
    experienceMin: parseExperienceMin(description),
    postedAt: raw.postedAt,
    description,
    sourceCredit: raw.credit,
  };
}

/** Hash of everything we store, so an unchanged job costs a read, not a write, on the next run. */
export async function contentHash(job: JobRecord): Promise<string> {
  const { id: _id, ...facts } = job;
  return (await sha256Hex(JSON.stringify(facts))).slice(0, 24);
}
