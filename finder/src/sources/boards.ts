/**
 * Job boards with a public API whose terms allow showing their jobs on a site
 * like this one, with credit and a link back:
 *   Himalayas (remote; show only on our own site, credit, use applicationLink)
 *   Remote OK (remote; link back)
 *   Adzuna    (India + 15 more countries; free display with an "Adzuna" label
 *              linking back, no login wall, only the excerpt Adzuna provides)
 *   Arbeitnow (mostly Europe; free API without a key; asks for a fee only for commercial use)
 *   Jobicy    (remote; own products allowed; keep Jobicy as the source with its own job link; at most hourly)
 *
 * We Work Remotely and Remotive are deliberately absent: their terms forbid a
 * public job search service (see README "Job sources").
 */
import { decodeEntities } from "../core/text";
import type { WorkMode } from "../core/types";
import { getJson, type FetchLike } from "./http";
import { clean, fromIso, fromUnixSeconds, type ParseResult } from "./types";

const asRecord = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

// ── Himalayas ────────────────────────────────────────────────────────────────

export const HIMALAYAS_FEED = "https://himalayas.app/jobs/api";
export const HIMALAYAS_SEARCH = "https://himalayas.app/jobs/api/search";

export function parseHimalayas(data: unknown): ParseResult {
  const result: ParseResult = { postings: [], skipped: 0 };
  for (const raw of (asRecord(data).jobs as unknown[]) ?? []) {
    const item = asRecord(raw);
    const title = clean(item.title);
    const company = clean(item.companyName);
    const url = clean(item.guid) || clean(item.applicationLink);
    if (!title || !company || !url) {
      result.skipped++;
      continue;
    }
    const restrictions = Array.isArray(item.locationRestrictions) ? item.locationRestrictions.map(clean).filter(Boolean) : [];
    result.postings.push({
      source: "himalayas",
      externalId: url,
      url,
      applyUrl: clean(item.applicationLink) || url,
      title,
      company,
      // Empty restrictions on Himalayas means "open worldwide" (their API docs).
      location: restrictions.join(", ") || "Worldwide",
      restrictions,
      statedMode: "remote",
      descriptionHtml: clean(item.description) || clean(item.excerpt) || null,
      postedAt: fromUnixSeconds(item.pubDate),
      credit: { label: "Himalayas", url },
    });
  }
  return result;
}

export async function fetchHimalayas(
  fetcher: FetchLike,
  options: { query?: string; country?: string; pages: number; apiKey?: string },
): Promise<ParseResult> {
  const headers: Record<string, string> = options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {};
  const merged: ParseResult = { postings: [], skipped: 0 };
  let cursor: string | null = null;
  for (let page = 1; page <= options.pages; page++) {
    let url: string;
    if (options.query) {
      const params = new URLSearchParams({ q: options.query, page: String(page), sort: "recent" });
      if (options.country) params.set("country", options.country);
      url = `${HIMALAYAS_SEARCH}?${params}`;
    } else {
      const params = new URLSearchParams({ limit: "20" });
      if (cursor) params.set("cursor", cursor);
      url = `${HIMALAYAS_FEED}?${params}`;
    }
    const data = await getJson(fetcher, url, headers);
    const parsed = parseHimalayas(data);
    merged.postings.push(...parsed.postings);
    merged.skipped += parsed.skipped;
    cursor = clean(asRecord(data).nextCursor) || null;
    if (parsed.postings.length === 0 || (!options.query && !cursor)) break;
  }
  return merged;
}

// ── Remote OK ────────────────────────────────────────────────────────────────

export const REMOTEOK_URL = "https://remoteok.com/api";

export function parseRemoteOk(data: unknown): ParseResult {
  const result: ParseResult = { postings: [], skipped: 0 };
  if (!Array.isArray(data)) return result;
  for (const raw of data) {
    const item = asRecord(raw);
    if ("legal" in item) continue; // the first element is Remote OK's API terms, not a job
    const title = clean(item.position);
    const company = clean(item.company);
    const url = clean(item.url);
    if (!title || !company || !url) {
      result.skipped++;
      continue;
    }
    result.postings.push({
      source: "remoteok",
      externalId: item.id != null ? String(item.id) : null,
      url,
      applyUrl: clean(item.apply_url) || url,
      title,
      company,
      location: clean(item.location) || null,
      statedMode: "remote",
      descriptionHtml: clean(item.description) || null,
      postedAt: fromUnixSeconds(item.epoch),
      credit: { label: "Remote OK", url },
    });
  }
  return result;
}

export async function fetchRemoteOk(fetcher: FetchLike): Promise<ParseResult> {
  return parseRemoteOk(await getJson(fetcher, REMOTEOK_URL));
}

// ── Adzuna ───────────────────────────────────────────────────────────────────

const ADZUNA_SITES: Record<string, string> = {
  in: "https://www.adzuna.in", gb: "https://www.adzuna.co.uk", us: "https://www.adzuna.com", de: "https://www.adzuna.de",
  ca: "https://www.adzuna.ca", au: "https://www.adzuna.com.au", sg: "https://www.adzuna.sg", nl: "https://www.adzuna.nl",
  fr: "https://www.adzuna.fr",
};

export function adzunaSite(country: string): string {
  return ADZUNA_SITES[country.toLowerCase()] ?? "https://www.adzuna.com";
}

function displayName(value: unknown): string {
  return typeof value === "string" ? value.trim() : clean(asRecord(value).display_name);
}

export function parseAdzuna(data: unknown, country: string): ParseResult {
  const result: ParseResult = { postings: [], skipped: 0 };
  for (const raw of (asRecord(data).results as unknown[]) ?? []) {
    const item = asRecord(raw);
    const title = clean(item.title).replace(/<\/?strong>/g, "");
    const company = displayName(item.company);
    const url = clean(item.redirect_url);
    if (!title || !company || !url) {
      result.skipped++;
      continue;
    }
    const location = asRecord(item.location);
    const area = Array.isArray(location.area) ? location.area.map(clean).filter(Boolean) : [];
    // Adzuna has no work-mode field, so read only explicit words in its title and excerpt.
    const words = `${title} ${clean(item.description)}`;
    const statedMode: WorkMode | null = /\bhybrid\b/i.test(words)
      ? "hybrid"
      : /\bremote\b|work from home|\bwfh\b/i.test(words)
        ? "remote"
        : null;
    result.postings.push({
      source: "adzuna",
      externalId: item.id != null ? String(item.id) : null,
      url,
      title,
      company,
      location: displayName(location) || area.join(", ") || null,
      statedMode,
      sourceCountry: country.toUpperCase(),
      // Adzuna gives an excerpt only; its terms need a commercial licence to show full descriptions.
      descriptionHtml: clean(item.description).replace(/<\/?strong>/g, "") || null,
      postedAt: fromIso(item.created),
      credit: { label: "Jobs by Adzuna", url: adzunaSite(country) },
    });
  }
  return result;
}

export async function fetchAdzuna(
  fetcher: FetchLike,
  options: { country: string; query: string; appId: string; appKey: string; maxDaysOld: number; perPage: number },
): Promise<ParseResult> {
  const params = new URLSearchParams({
    app_id: options.appId,
    app_key: options.appKey,
    what: options.query,
    results_per_page: String(options.perPage),
    max_days_old: String(options.maxDaysOld),
    sort_by: "date",
    "content-type": "application/json",
  });
  const url = `https://api.adzuna.com/v1/api/jobs/${encodeURIComponent(options.country.toLowerCase())}/search/1?${params}`;
  return parseAdzuna(await getJson(fetcher, url), options.country);
}

// ── Arbeitnow ────────────────────────────────────────────────────────────────

export const ARBEITNOW_URL = "https://www.arbeitnow.com/api/job-board-api";

/** One page can hold 300 jobs, newest first. `keep` caps the work one run does on a free Worker. */
export function parseArbeitnow(data: unknown, keep = 100): ParseResult {
  const result: ParseResult = { postings: [], skipped: 0 };
  for (const raw of ((asRecord(data).data as unknown[]) ?? []).slice(0, keep)) {
    const item = asRecord(raw);
    const title = clean(item.title);
    const company = clean(item.company_name);
    const url = clean(item.url);
    if (!title || !company || !url) {
      result.skipped++;
      continue;
    }
    result.postings.push({
      source: "arbeitnow",
      externalId: clean(item.slug) || null,
      url,
      title,
      company,
      location: clean(item.location) || null,
      statedMode: item.remote === true ? "remote" : null,
      descriptionHtml: clean(item.description) || null,
      postedAt: fromUnixSeconds(item.created_at),
      credit: { label: "Arbeitnow", url },
    });
  }
  return result;
}

export async function fetchArbeitnow(fetcher: FetchLike, keep: number): Promise<ParseResult> {
  return parseArbeitnow(await getJson(fetcher, ARBEITNOW_URL), keep);
}

// ── Jobicy ───────────────────────────────────────────────────────────────────

export const JOBICY_URL = "https://jobicy.com/api/jobs";

export function parseJobicy(data: unknown): ParseResult {
  const result: ParseResult = { postings: [], skipped: 0 };
  for (const raw of (asRecord(data).jobs as unknown[]) ?? []) {
    const item = asRecord(raw);
    const title = decodeEntities(clean(item.jobTitle));
    const company = decodeEntities(clean(item.companyName));
    const url = clean(item.url);
    if (!title || !company || !url) {
      result.skipped++;
      continue;
    }
    const places = decodeEntities(clean(item.jobGeo));
    result.postings.push({
      source: "jobicy",
      externalId: item.id != null ? String(item.id) : null,
      url,
      title,
      company,
      location: places || null,
      restrictions: places.split(",").map((place) => place.trim()).filter(Boolean),
      statedMode: "remote",
      descriptionHtml: clean(item.jobDescription) || clean(item.jobExcerpt) || null,
      postedAt: fromIso(clean(item.pubDate).replace(" ", "T")),
      credit: { label: "Jobicy", url },
    });
  }
  return result;
}

export async function fetchJobicy(fetcher: FetchLike, options: { count: number; tag?: string }): Promise<ParseResult> {
  const params = new URLSearchParams({ count: String(options.count), ...(options.tag ? { tag: options.tag } : {}) });
  return parseJobicy(await getJson(fetcher, `${JOBICY_URL}?${params}`));
}
