/**
 * Turns what a source says about a job's place into facts the checkboxes use.
 *
 * Rules (same spirit as Nana's location_eligibility, generalized):
 * 1. Never guess. A location the source does not state stays unknown.
 * 2. Explicit source fields win (Lever workplaceType, Himalayas locationRestrictions,
 *    Adzuna's country), then place names, then words like "remote" or "hybrid".
 * 3. A job that lists only a city is "office" with workModeInferred = true, so the
 *    UI can say "city listed, work mode not stated" instead of pretending to know.
 */
import type { RemoteScope, WorkMode } from "./types";

export interface PlaceInput {
  /** Free-text location(s) from the source, e.g. "Bengaluru, India | Remote - US". */
  location?: string | null;
  /** Countries or regions the source says applicants must be in. */
  restrictions?: readonly string[];
  /** Work mode stated by the source itself (Lever workplaceType, Ashby isRemote, remote-only boards). */
  statedMode?: WorkMode | null;
  /** Country the source searched in (Adzuna); the job is located there. ISO alpha-2. */
  sourceCountry?: string | null;
  title?: string | null;
}

export interface PlaceFacts {
  workMode: WorkMode;
  workModeInferred: boolean;
  countries: string[];
  remoteScope: RemoteScope;
  inIndia: boolean;
  international: boolean;
}

/** Country names and common aliases -> ISO alpha-2. Longest names are matched first. */
const COUNTRIES: Record<string, string> = {
  india: "IN", bharat: "IN", "united states": "US", "united states of america": "US", usa: "US", us: "US", america: "US",
  "united kingdom": "GB", uk: "GB", "great britain": "GB", england: "GB", scotland: "GB", wales: "GB", ireland: "IE",
  germany: "DE", deutschland: "DE", france: "FR", spain: "ES", portugal: "PT", italy: "IT", netherlands: "NL",
  "the netherlands": "NL", belgium: "BE", switzerland: "CH", austria: "AT", sweden: "SE", norway: "NO", denmark: "DK",
  finland: "FI", poland: "PL", "czech republic": "CZ", czechia: "CZ", romania: "RO", hungary: "HU", greece: "GR",
  ukraine: "UA", estonia: "EE", lithuania: "LT", latvia: "LV", serbia: "RS", croatia: "HR", bulgaria: "BG",
  turkey: "TR", "türkiye": "TR", israel: "IL", "united arab emirates": "AE", uae: "AE", dubai: "AE",
  "saudi arabia": "SA", qatar: "QA", egypt: "EG", nigeria: "NG", kenya: "KE", "south africa": "ZA", canada: "CA",
  mexico: "MX", brazil: "BR", argentina: "AR", colombia: "CO", chile: "CL", peru: "PE", australia: "AU",
  "new zealand": "NZ", singapore: "SG", malaysia: "MY", indonesia: "ID", philippines: "PH", vietnam: "VN",
  thailand: "TH", japan: "JP", "south korea": "KR", korea: "KR", china: "CN", "hong kong": "HK", taiwan: "TW",
  pakistan: "PK", bangladesh: "BD", "sri lanka": "LK", nepal: "NP",
};

/** Cities that identify their country on their own. */
const CITIES: Record<string, string> = {
  bengaluru: "IN", bangalore: "IN", mumbai: "IN", bombay: "IN", delhi: "IN", "new delhi": "IN", ncr: "IN",
  gurugram: "IN", gurgaon: "IN", noida: "IN", hyderabad: "IN", chennai: "IN", pune: "IN", kolkata: "IN",
  calcutta: "IN", ahmedabad: "IN", kochi: "IN", cochin: "IN", jaipur: "IN", indore: "IN", chandigarh: "IN",
  coimbatore: "IN", thiruvananthapuram: "IN", trivandrum: "IN", bhubaneswar: "IN", lucknow: "IN", nagpur: "IN",
  mysuru: "IN", mysore: "IN", vadodara: "IN", surat: "IN", visakhapatnam: "IN",
  "san francisco": "US", "new york": "US", nyc: "US", seattle: "US", austin: "US", boston: "US", chicago: "US",
  "los angeles": "US", denver: "US", atlanta: "US", "san jose": "US", "palo alto": "US", "mountain view": "US",
  "salt lake city": "US", miami: "US", dallas: "US", portland: "US", washington: "US",
  london: "GB", manchester: "GB", edinburgh: "GB", dublin: "IE", berlin: "DE", munich: "DE", hamburg: "DE",
  paris: "FR", amsterdam: "NL", madrid: "ES", barcelona: "ES", lisbon: "PT", zurich: "CH", stockholm: "SE",
  warsaw: "PL", toronto: "CA", vancouver: "CA", montreal: "CA", sydney: "AU", melbourne: "AU", tokyo: "JP",
  "tel aviv": "IL", "abu dhabi": "AE", riyadh: "SA", "kuala lumpur": "MY", jakarta: "ID", manila: "PH",
  "ho chi minh city": "VN", bangkok: "TH", seoul: "KR", "são paulo": "BR", "sao paulo": "BR", "mexico city": "MX",
};

/** Regions: whether they include India, and whether they reach beyond it. */
const REGIONS: Record<string, { india: boolean; beyond: boolean }> = {
  worldwide: { india: true, beyond: true }, anywhere: { india: true, beyond: true }, global: { india: true, beyond: true },
  "anywhere in the world": { india: true, beyond: true }, international: { india: true, beyond: true },
  apac: { india: true, beyond: true }, asia: { india: true, beyond: true }, "asia pacific": { india: true, beyond: true },
  "south asia": { india: true, beyond: true }, "ist timezone": { india: true, beyond: false },
  emea: { india: false, beyond: true }, europe: { india: false, beyond: true }, eu: { india: false, beyond: true },
  "european union": { india: false, beyond: true }, latam: { india: false, beyond: true },
  "latin america": { india: false, beyond: true }, "north america": { india: false, beyond: true },
  americas: { india: false, beyond: true }, "middle east": { india: false, beyond: true }, africa: { india: false, beyond: true },
};

const WORLDWIDE_WORDS = new Set(["worldwide", "anywhere", "global", "anywhere in the world", "international"]);

function wordRegex(words: string[]): RegExp {
  const alternatives = words
    .sort((a, b) => b.length - a.length)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+"))
    .join("|");
  return new RegExp(`(?<![\\p{L}\\p{N}])(${alternatives})(?![\\p{L}\\p{N}])`, "giu");
}

const COUNTRY_RE = wordRegex(Object.keys(COUNTRIES).filter((name) => name !== "us"));
// "US" only in capitals, so the English word "us" ("join us") is not read as a country.
const US_RE = /(?<![A-Za-z])(US|U\.S\.A?\.?)(?![A-Za-z])/g;
const CITY_RE = wordRegex(Object.keys(CITIES));
const REGION_RE = wordRegex(Object.keys(REGIONS));
const REMOTE_RE = /\b(fully\s+remote|remote|work\s+from\s+home|wfh|home[\s-]based|distributed|telecommute)\b/i;
const HYBRID_RE = /\bhybrid\b/i;
const OFFICE_RE = /\b(on-?site|in[\s-]office|office[\s-]based|work\s+from\s+office|wfo)\b/i;

function placesIn(text: string): { countries: Set<string>; regions: Set<string> } {
  const countries = new Set<string>();
  const regions = new Set<string>();
  for (const match of text.matchAll(COUNTRY_RE)) {
    const code = COUNTRIES[match[1]!.toLowerCase().replace(/\s+/g, " ")];
    if (code) countries.add(code);
  }
  for (const _match of text.matchAll(US_RE)) countries.add("US");
  for (const match of text.matchAll(CITY_RE)) {
    const code = CITIES[match[1]!.toLowerCase().replace(/\s+/g, " ")];
    if (code) countries.add(code);
  }
  for (const match of text.matchAll(REGION_RE)) regions.add(match[1]!.toLowerCase().replace(/\s+/g, " "));
  return { countries, regions };
}

/** A title without its place and work-mode words, so "Engineer (Pune)" and "Engineer - Remote, India" read the same. */
export function withoutPlaces(text: string): string {
  let rest = text;
  for (const pattern of [COUNTRY_RE, US_RE, CITY_RE, REGION_RE]) rest = rest.replace(pattern, " ");
  return rest.replace(new RegExp(`${REMOTE_RE.source}|${HYBRID_RE.source}|${OFFICE_RE.source}`, "gi"), " ");
}

function modeFromWords(text: string): WorkMode | null {
  if (HYBRID_RE.test(text)) return "hybrid";
  if (OFFICE_RE.test(text)) return "office";
  if (REMOTE_RE.test(text)) return "remote";
  return null;
}

export function classifyPlace(input: PlaceInput): PlaceFacts {
  const locationText = [input.location ?? "", input.title ?? ""].join(" | ");
  const restrictionText = (input.restrictions ?? []).join(" | ");
  const fromLocation = placesIn(input.location ?? "");
  const fromRestrictions = placesIn(restrictionText);

  const countries = new Set<string>([...fromLocation.countries, ...fromRestrictions.countries]);
  if (input.sourceCountry) countries.add(input.sourceCountry.toUpperCase());
  const regions = new Set<string>([...fromLocation.regions, ...fromRestrictions.regions]);

  let workMode: WorkMode = input.statedMode && input.statedMode !== "unknown" ? input.statedMode : "unknown";
  let workModeInferred = false;
  if (workMode === "unknown") {
    const fromWords = modeFromWords(locationText);
    if (fromWords) workMode = fromWords;
    else if (countries.size > 0 && (input.location ?? "").trim()) {
      workMode = "office";
      workModeInferred = true;
    }
  }

  let remoteScope: RemoteScope = "not_remote";
  if (workMode === "remote") {
    const worldwide = [...regions].some((region) => WORLDWIDE_WORDS.has(region));
    if (worldwide) remoteScope = "worldwide";
    else if (countries.size > 0 || regions.size > 0) remoteScope = "countries";
    else remoteScope = "unknown";
  }

  const regionIncludesIndia = [...regions].some((region) => REGIONS[region]?.india);
  const regionBeyondIndia = [...regions].some((region) => REGIONS[region]?.beyond);
  const inIndia = countries.has("IN") || regionIncludesIndia;
  const international = [...countries].some((code) => code !== "IN") || regionBeyondIndia;

  return {
    workMode,
    workModeInferred,
    countries: [...countries].sort(),
    remoteScope,
    inIndia,
    international,
  };
}

/** Plain-words reason shown under each result, e.g. "Remote, open to India". */
export function describePlace(facts: Pick<PlaceFacts, "workMode" | "workModeInferred" | "remoteScope" | "inIndia" | "international" | "countries">): string {
  if (facts.workMode === "remote") {
    if (facts.remoteScope === "worldwide") return "Remote, open worldwide";
    if (facts.inIndia && facts.international) return "Remote, open to India and abroad";
    if (facts.inIndia) return "Remote, open to India";
    if (facts.international) return `Remote, limited to ${facts.countries.join(", ") || "other regions"}`;
    return "Remote, location not stated";
  }
  const mode = facts.workMode === "hybrid" ? "Hybrid" : facts.workMode === "office" ? "Office" : "Work mode not stated";
  const suffix = facts.workModeInferred ? " (city listed, mode not stated)" : "";
  if (facts.inIndia && !facts.international) return `${mode} in India${suffix}`;
  if (facts.international && !facts.inIndia) return `${mode} abroad (${facts.countries.join(", ") || "region"})${suffix}`;
  if (facts.inIndia && facts.international) return `${mode}, India and abroad${suffix}`;
  return `${mode}, location not stated`;
}
