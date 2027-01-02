/**
 * Company job boards on Greenhouse, Lever and Ashby. These boards publish public
 * JSON meant for embedding a company's openings: the polite, official way to read
 * a careers page. Ported from Nana's scouts/ats.py.
 */
import { decodeEntities } from "../core/text";
import type { WorkMode } from "../core/types";
import { getJson, type FetchLike } from "./http";
import { clean, fromIso, SourceError, type ParseResult, type RawPosting } from "./types";

export type AtsType = "greenhouse" | "lever" | "ashby";

function modeFrom(text: string): WorkMode | null {
  const lowered = text.toLowerCase().replace(/[-\s]/g, "");
  if (lowered.includes("remote")) return "remote";
  if (lowered.includes("hybrid")) return "hybrid";
  if (lowered.includes("onsite") || lowered.includes("inoffice")) return "office";
  return null;
}

const asRecord = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

export function parseGreenhouse(data: unknown, company: string): ParseResult {
  const result: ParseResult = { postings: [], skipped: 0 };
  for (const raw of (asRecord(data).jobs as unknown[]) ?? []) {
    const item = asRecord(raw);
    const title = clean(item.title);
    const url = clean(item.absolute_url);
    if (!title || !url) {
      result.skipped++;
      continue;
    }
    const location = clean(asRecord(item.location).name) || null;
    result.postings.push({
      source: "greenhouse",
      externalId: item.id != null ? String(item.id) : null,
      url,
      title,
      company: clean(item.company_name) || company,
      location,
      statedMode: location ? modeFrom(location) : null,
      descriptionHtml: decodeEntities(clean(item.content)),
      postedAt: fromIso(item.first_published),
      credit: { label: `${clean(item.company_name) || company} careers`, url },
    });
  }
  return result;
}

export function parseLever(data: unknown, company: string): ParseResult {
  const result: ParseResult = { postings: [], skipped: 0 };
  if (!Array.isArray(data)) throw new SourceError("lever: expected a JSON list");
  for (const raw of data) {
    const item = asRecord(raw);
    const title = clean(item.text);
    const url = clean(item.hostedUrl);
    if (!title || !url) {
      result.skipped++;
      continue;
    }
    const categories = asRecord(item.categories);
    const all = Array.isArray(categories.allLocations) ? categories.allLocations.map(clean).filter(Boolean) : [];
    const locations = all.length ? all : clean(categories.location) ? [clean(categories.location)] : [];
    const workplace = clean(item.workplaceType).toLowerCase();
    const lists = Array.isArray(item.lists) ? item.lists.map(asRecord) : [];
    const description = [clean(item.description), ...lists.map((block) => `<h3>${clean(block.text)}</h3><ul>${clean(block.content)}</ul>`), clean(item.additional)].join("\n");
    result.postings.push({
      source: "lever",
      externalId: clean(item.id) || null,
      url,
      applyUrl: clean(item.applyUrl) || url,
      title,
      company,
      location: locations.join(" | ") || null,
      statedMode: workplace === "remote" ? "remote" : workplace === "hybrid" ? "hybrid" : workplace === "onsite" ? "office" : null,
      descriptionHtml: description,
      postedAt: typeof item.createdAt === "number" ? item.createdAt : null,
      credit: { label: `${company} careers`, url },
    });
  }
  return result;
}

export function parseAshby(data: unknown, company: string): ParseResult {
  const result: ParseResult = { postings: [], skipped: 0 };
  for (const raw of (asRecord(data).jobs as unknown[]) ?? []) {
    const item = asRecord(raw);
    if (item.isListed === false) continue; // the company hid it on purpose
    const title = clean(item.title);
    const url = clean(item.jobUrl);
    if (!title || !url) {
      result.skipped++;
      continue;
    }
    const secondary = Array.isArray(item.secondaryLocations) ? item.secondaryLocations.map((extra) => clean(asRecord(extra).location)) : [];
    const locations = [clean(item.location), ...secondary].filter(Boolean);
    let statedMode = modeFrom(clean(item.workplaceType));
    if (!statedMode && item.isRemote === true) statedMode = "remote";
    result.postings.push({
      source: "ashby",
      externalId: clean(item.id) || null,
      url,
      applyUrl: clean(item.applyUrl) || url,
      title,
      company,
      location: locations.join(" | ") || null,
      statedMode,
      descriptionHtml: clean(item.descriptionHtml) || null,
      postedAt: fromIso(item.publishedAt),
      credit: { label: `${company} careers`, url },
    });
  }
  return result;
}

const BOARD_URLS: Record<AtsType, (slug: string) => string> = {
  greenhouse: (slug) => `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs?content=true`,
  lever: (slug) => `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`,
  ashby: (slug) => `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}`,
};

const PARSERS: Record<AtsType, (data: unknown, company: string) => ParseResult> = { greenhouse: parseGreenhouse, lever: parseLever, ashby: parseAshby };

export async function fetchBoard(fetcher: FetchLike, type: AtsType, slug: string, company: string): Promise<ParseResult> {
  return PARSERS[type](await getJson(fetcher, BOARD_URLS[type](slug)), company);
}

/** Only the links of the jobs on a board, while someone waits for the answer. Greenhouse can leave the long texts out. */
export async function fetchBoardLinks(fetcher: FetchLike, type: AtsType, slug: string): Promise<string[]> {
  const data = await getJson(fetcher, BOARD_URLS[type](slug).replace("?content=true", ""), {}, 8_000);
  return PARSERS[type](data, slug).postings.map((posting) => posting.url);
}
