/** What every source adapter produces, before normalization. Adapters fill only what the source says. */
import type { WorkMode } from "../core/types";

export interface RawPosting {
  source: string;
  externalId: string | null;
  url: string;
  /** Where the Apply button goes. Defaults to url. Himalayas requires its own applicationLink, unchanged. */
  applyUrl?: string;
  title: string;
  company: string;
  location: string | null;
  restrictions?: string[];
  statedMode?: WorkMode | null;
  sourceCountry?: string | null;
  descriptionHtml: string | null;
  postedAt: number | null;
  credit: { label: string; url: string };
}

export interface ParseResult {
  postings: RawPosting[];
  /** Items missing a title, company or link: counted, never invented. */
  skipped: number;
}

export class SourceError extends Error {
  constructor(message: string, readonly kind: "error" | "blocked" | "gone" = "error") {
    super(message);
    this.name = "SourceError";
  }
}

export function clean(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function fromIso(value: unknown): number | null {
  if (typeof value !== "string" || !value) return null;
  const withZone = /[zZ]|[+-]\d{2}:?\d{2}$/.test(value) ? value : `${value}Z`;
  const time = Date.parse(withZone);
  return Number.isNaN(time) ? null : time;
}

export function fromUnixSeconds(value: unknown): number | null {
  const seconds = typeof value === "string" ? Number(value) : value;
  return typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
}
