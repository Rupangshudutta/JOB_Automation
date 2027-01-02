/** Asks a company's own board whether one job is still on it, just before Nana spends the person's AI tokens on that job. */
import { canonicalUrl, sha256Hex } from "../core/text";
import { fetchBoardLinks } from "../sources/ats";
import type { FetchLike } from "../sources/http";
import { SOURCES } from "./units";

/** True or false when the board says so. Null when nobody can tell: a feed, a pasted job, or a board that does not answer. */
export async function isListed(db: D1Database, fetcher: FetchLike, job: { source: string; url: string }): Promise<boolean | null> {
  if (!SOURCES.companies.some((company) => company.type === job.source)) return null;
  const id = (await sha256Hex(job.url)).slice(0, 32);
  const row = await db.prepare("SELECT unit FROM jobs WHERE id = ?").bind(id).first<{ unit: string }>();
  if (!row) return false; // it left the index, because the board stopped listing it
  const board = SOURCES.companies.find((company) => `ats:${company.type}:${company.slug}` === row.unit);
  if (!board) return null;
  try {
    const links = await fetchBoardLinks(fetcher, board.type, board.slug);
    return links.length ? links.some((link) => canonicalUrl(link) === job.url) : null;
  } catch {
    return null;
  }
}
