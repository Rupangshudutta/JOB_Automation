/**
 * Rule-based resume -> CandidateProfile. Runs in the browser, needs no LLM, and
 * is the fallback when the LLM fails. The user always reviews and edits the
 * result before searching, so this aims to be a good draft, not perfect.
 */
import { classifyPlace } from "./classify";
import { findSkillsWithEvidence } from "./skills";
import type { CandidateProfile, Seniority } from "./types";

const ROLE_WORDS =
  "developer|engineer|architect|consultant|analyst|administrator|admin|designer|scientist|manager|lead|programmer|specialist|tester|devops|sre";
const ROLE_LINE = new RegExp(`^[A-Za-z][A-Za-z0-9 .,+#/&()-]{2,70}\\b(${ROLE_WORDS})\\b[A-Za-z0-9 .,+#/&()-]{0,40}$`, "i");
/** Longer than this and it is a sentence that mentions a role. */
const MAX_TITLE_WORDS = 7;
const NOT_A_TITLE = /@|https?:|\d{4}|\+\d|phone|email|linkedin|github|address|curriculum|resume/i;

const YEARS = /(\d{1,2}(?:\.\d)?)\s*\+?\s*(?:years?|yrs?)\b(?:\s+of)?(?:\s+[\w/+.#-]+){0,3}?\s+(?:experience|exp\b)/gi;
const MONTHS = "jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec";
const DATE_RANGE = new RegExp(
  `\\b(?:(${MONTHS})[a-z]*\\.?\\s+)?((?:19|20)\\d{2})\\s*(?:-|–|—|to)\\s*(?:(?:(${MONTHS})[a-z]*\\.?\\s+)?((?:19|20)\\d{2})|(present|current|now|till date|today))`,
  "gi",
);
const EDUCATION_LINE = /\b(b\.?\s?tech|b\.?e\b|bachelor|master|m\.?\s?tech|mba|degree|university|college|school|class x|cgpa|gpa)\b/i;

function monthIndex(name: string | undefined): number {
  if (!name) return 0;
  return Math.max(0, MONTHS.split("|").indexOf(name.toLowerCase().slice(0, 3)));
}

/** Years of work from "Sep 2025 - Present" style ranges, skipping education lines. */
export function yearsFromDateRanges(text: string, now = new Date()): number | null {
  let months = 0;
  for (const line of text.split(/\r?\n/)) {
    if (EDUCATION_LINE.test(line)) continue;
    for (const match of line.matchAll(DATE_RANGE)) {
      const startYear = Number(match[2]);
      const start = startYear * 12 + monthIndex(match[1]);
      const end = match[5] ? now.getUTCFullYear() * 12 + now.getUTCMonth() : Number(match[4]) * 12 + monthIndex(match[3]);
      if (end > start && end - start < 12 * 45) months += end - start;
    }
  }
  return months > 0 ? Math.round((months / 12) * 10) / 10 : null;
}

export function seniorityFromYears(years: number | null): Seniority | null {
  if (years === null) return null;
  if (years < 2) return "junior";
  if (years < 5) return "mid";
  if (years < 9) return "senior";
  return "lead";
}

export function extractProfile(resumeText: string): CandidateProfile {
  const lines = resumeText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

  const titles: string[] = [];
  for (const line of lines.slice(0, 60)) {
    if (line.length > 80 || NOT_A_TITLE.test(line)) continue;
    // "Salesforce Developer | Apex, LWC" and "Salesforce Developer with one year of experience." both name one role.
    const title = line.replace(/\s*[|•·–—].*$|\s+-\s.*$/, "").replace(/\s+(?:with|having|who|seeking|looking|skilled|experienced)\b.*$/i, "").replace(/[.,;:\s]+$/, "");
    if (ROLE_LINE.test(title) && title.split(/\s+/).length <= MAX_TITLE_WORDS && !titles.some((existing) => existing.toLowerCase() === title.toLowerCase())) titles.push(title);
    if (titles.length >= 4) break;
  }

  const stated = [...resumeText.matchAll(YEARS)].map((match) => Number(match[1])).filter((n) => n <= 45);
  const totalYears = stated.length ? Math.max(...stated) : yearsFromDateRanges(resumeText);

  const header = lines.slice(0, 12).join(" | ");
  const place = classifyPlace({ location: header });
  const homeCountry = place.countries.includes("IN") ? "IN" : (place.countries[0] ?? null);

  return {
    headline: titles[0] ?? null,
    targetRoles: titles.slice(0, 3),
    skills: findSkillsWithEvidence(resumeText).map(({ name, evidence }) => ({ name, evidence })),
    totalYears,
    seniority: seniorityFromYears(totalYears),
    homeCountry,
  };
}
