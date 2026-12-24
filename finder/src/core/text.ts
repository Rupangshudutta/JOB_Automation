/** Small text helpers shared by ingest (Worker) and profile building (browser). */

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘",
  rdquo: "”", ldquo: "“", hellip: "…", bull: "•",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, code: string) => {
    if (code.startsWith("#x") || code.startsWith("#X")) return safeChar(parseInt(code.slice(2), 16), whole);
    if (code.startsWith("#")) return safeChar(parseInt(code.slice(1), 10), whole);
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

function safeChar(codePoint: number, fallback: string): string {
  return Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : fallback;
}

/**
 * HTML to plain text, cheaply. Ingest runs on a Worker with a small CPU budget,
 * so this is a few regex passes, not a DOM parser. Block tags become line breaks.
 */
export function htmlToText(html: string | null | undefined, maxChars = 6000): string {
  if (!html) return "";
  // Greenhouse sends entity-escaped HTML (&lt;p&gt;); decode once first if it looks escaped.
  const source = /&lt;[a-z]/i.test(html) && !/<[a-z]/i.test(html) ? decodeEntities(html) : html;
  const text = source
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\s*(br|\/p|\/div|\/li|\/h[1-6]|\/tr)\s*\/?>/gi, "\n")
    .replace(/<li[^>]*>/gi, "\n• ")
    .replace(/<[^>]+>/g, " ");
  return decodeEntities(text)
    .replace(/[ \t\f\v\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, maxChars);
}

/** Drops tracking parameters and fragments so the same job from two links gets one id. */
export function canonicalUrl(raw: string): string {
  try {
    const url = new URL(raw);
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|ref$|source$|gh_src$|lever-source)/i.test(key)) url.searchParams.delete(key);
    }
    url.hostname = url.hostname.toLowerCase();
    return url.toString().replace(/\/$/, "");
  } catch {
    return raw.trim();
  }
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

const YEARS_BEFORE =
  /(\d{1,2})\s*(?:\+|plus)?\s*(?:(?:-|–|to)\s*(\d{1,2})\s*)?\+?\s*(?:years?|yrs?)\b(?:\s+of)?(?:\s+[\w/+.#-]+){0,4}?\s+experience/gi;
const YEARS_AFTER = /experience\s*(?:of|:|-|–)?\s*(\d{1,2})\s*\+?\s*(?:(?:-|–|to)\s*(\d{1,2}))?\s*\+?\s*(?:years?|yrs?)\b/gi;

/**
 * Required years of experience ("3+ years of experience", "Experience: 2-4 years").
 * Same rules as Nana's parse_experience: the strictest minimum wins, noise like
 * "founded 100 years ago" is ignored.
 */
export function parseExperienceMin(text: string): number | null {
  const minimums: number[] = [];
  for (const pattern of [YEARS_BEFORE, YEARS_AFTER]) {
    for (const match of text.matchAll(pattern)) {
      const low = Number(match[1]);
      const high = match[2] ? Number(match[2]) : null;
      if (low > 30 || (high !== null && (high > 40 || high < low))) continue;
      minimums.push(low);
    }
  }
  return minimums.length ? Math.max(...minimums) : null;
}

const TITLE_SYNONYMS: Record<string, string> = {
  dev: "developer", devs: "developer", developers: "developer", engg: "engineer", eng: "engineer", engineers: "engineer",
  swe: "software engineer", sde: "software engineer", sr: "senior", jr: "junior", mgr: "manager", fe: "frontend",
  be: "backend", "front-end": "frontend", "back-end": "backend", "full-stack": "fullstack", js: "javascript",
  ts: "typescript", ml: "machine learning", ai: "ai", qa: "qa", sfdc: "salesforce",
};
const TITLE_STOPWORDS = new Set([
  "and", "or", "the", "a", "an", "of", "for", "in", "to", "with", "at", "remote", "hybrid", "onsite", "wfh",
  "senior", "junior", "lead", "principal", "staff", "intern", "i", "ii", "iii", "iv", "1", "2", "3",
]);

/** Title words that carry meaning ("Sr. Salesforce Dev (Remote)" -> salesforce, developer). */
export function titleTokens(title: string): string[] {
  const words = title
    .toLowerCase()
    .replace(/[()[\],/|:;!?]/g, " ")
    .split(/\s+/)
    .map((word) => word.replace(/^[.\-]+|[.\-]+$/g, ""))
    .filter(Boolean);
  const expanded = words.flatMap((word) => (TITLE_SYNONYMS[word] ?? word).split(" "));
  return [...new Set(expanded.filter((word) => !TITLE_STOPWORDS.has(word) && word.length > 1))];
}
