import { describe, expect, it } from "vitest";
import { extractProfile, yearsFromDateRanges } from "../src/core/profile";
import { matchesScope } from "../src/core/scope";
import { dropRepeats } from "../src/core/dedupe";
import { rankJobs, skillCoverage, titleSimilarity, seniorityFit } from "../src/core/score";
import { findSkills, slugForSkillName } from "../src/core/skills";
import { canonicalUrl, htmlToText, parseExperienceMin, titleTokens } from "../src/core/text";
import type { CandidateProfile, JobRecord } from "../src/core/types";

describe("skills", () => {
  it("finds Salesforce and web skills, including short ones", () => {
    const found = findSkills("Apex, SOQL, LWC and Lightning Web Components with TypeScript, Node.js and C#");
    expect(found).toEqual(expect.arrayContaining(["apex", "soql", "lwc", "typescript", "nodejs", "csharp"]));
  });
  it("does not read Java inside JavaScript or React inside React Native", () => {
    expect(findSkills("JavaScript developer")).not.toContain("java");
    expect(findSkills("React Native apps")).toEqual(["reactnative"]);
  });
  it("does not match inside longer words", () => {
    expect(findSkills("excellent communication, iOSification")).toEqual([]);
  });
  it("maps written names to slugs", () => {
    expect(slugForSkillName("Lightning Web Components")).toBe("lwc");
    expect(slugForSkillName("node.js")).toBe("nodejs");
    expect(slugForSkillName("Basket weaving")).toBeNull();
  });
});

describe("text", () => {
  it("turns HTML into readable text, including Greenhouse's escaped HTML", () => {
    expect(htmlToText("<p>Hello&nbsp;<b>world</b></p><ul><li>One</li></ul>")).toBe("Hello world\n\n• One");
    expect(htmlToText("&lt;p&gt;Escaped &amp;amp; fine&lt;/p&gt;")).toBe("Escaped & fine");
  });
  it("drops tracking parameters from URLs", () => {
    expect(canonicalUrl("https://Jobs.Example.com/a/1?utm_source=x&id=7#top")).toBe("https://jobs.example.com/a/1?id=7");
  });
  it("reads required years like Nana does", () => {
    expect(parseExperienceMin("We need 3+ years of experience with Apex")).toBe(3);
    expect(parseExperienceMin("Experience: 2-4 years")).toBe(2);
    expect(parseExperienceMin("Founded 100 years ago, no experience needed")).toBeNull();
  });
  it("normalizes title words", () => {
    expect(titleTokens("Sr. Salesforce Dev (Remote)")).toEqual(["salesforce", "developer"]);
  });
});

describe("profile extraction", () => {
  const resume = [
    "Asha Rao",
    "Salesforce Developer",
    "Kolkata, India | asha@example.com",
    "Experience",
    "Salesforce Developer, Acme — Sep 2023 - Present",
    "Built LWC components and Apex triggers; SOQL tuning; Flow Builder automation.",
    "Skills: TypeScript, Angular, Node.js, PostgreSQL, Git",
    "Education: B.Tech Computer Science, 2019 - 2023",
  ].join("\n");

  it("builds a draft profile with evidence", () => {
    const profile = extractProfile(resume);
    expect(profile.headline).toBe("Salesforce Developer");
    expect(profile.homeCountry).toBe("IN");
    expect(profile.skills.map((skill) => skill.name)).toEqual(expect.arrayContaining(["Apex", "Lightning Web Components", "SOQL", "TypeScript"]));
    expect(profile.skills.find((skill) => skill.name === "Apex")?.evidence).toContain("Apex triggers");
  });
  it("counts work date ranges and skips education", () => {
    const years = yearsFromDateRanges(resume, new Date(Date.UTC(2026, 11, 1)));
    expect(years).toBe(3.3); // Sep 2023 to Dec 2026 is 39 months
  });
  it("prefers a stated number of years", () => {
    expect(extractProfile("Java Developer\n4 years of experience in Spring Boot").totalYears).toBe(4);
  });
});

const NOW = Date.UTC(2026, 11, 24);
const job = (overrides: Partial<JobRecord>): JobRecord => ({
  id: "a".repeat(32), source: "test", url: "https://x.test/1", applyUrl: "https://x.test/1", title: "Software Engineer",
  company: "X", location: "Bengaluru", workMode: "office", workModeInferred: true, countries: ["IN"], remoteScope: "not_remote",
  inIndia: true, international: false, skills: [], experienceMin: null, postedAt: NOW - 86_400_000, description: "",
  sourceCredit: { label: "X careers", url: "https://x.test/1" }, ...overrides,
});
const profile: CandidateProfile = {
  headline: "Salesforce Developer", targetRoles: ["Salesforce Developer"],
  skills: [{ name: "Apex", evidence: "" }, { name: "LWC", evidence: "" }, { name: "SOQL", evidence: "" }],
  totalYears: 1.5, seniority: "junior", homeCountry: "IN",
};

describe("scoring", () => {
  it("rewards covering a short skill list over a long one", () => {
    const have = new Set(["apex", "lwc"]);
    expect(skillCoverage(["apex", "lwc"], have)).toBe(1);
    expect(skillCoverage(["apex", "lwc", "java", "aws", "kafka", "spark"], have)).toBeLessThan(0.5);
    expect(skillCoverage([], have)).toBe(0);
  });
  it("matches titles through synonyms", () => {
    expect(titleSimilarity("Sr. SFDC Dev", ["Salesforce Developer"])).toBe(1);
    expect(titleSimilarity("Marketing Manager", ["Salesforce Developer"])).toBe(0);
  });
  it("ranks a job above your level lower, but never drops it", () => {
    const fit = (experienceMin: number | null) => seniorityFit({ title: "Developer", experienceMin }, 1.5, "junior");
    expect([fit(1), fit(3), fit(10)]).toEqual([1, 0.6, 0.3]);
  });
  it("does not trust a job that lists a single skill as much as one that lists several", () => {
    const have = new Set(["apex", "python"]);
    expect(skillCoverage(["python"], have)).toBeLessThan(skillCoverage(["apex", "python"], have));
  });
  it("ranks the fitting job first and explains it", () => {
    const ranked = rankJobs(
      [
        job({ id: "b".repeat(32), title: "Data Engineer", skills: ["python", "spark", "aws"] }),
        job({ id: "c".repeat(32), title: "Salesforce Developer", skills: ["salesforce", "apex", "lwc", "soql"] }),
        job({ id: "d".repeat(32), title: "Principal Salesforce Architect", skills: ["apex"], experienceMin: 10 }),
      ],
      profile,
      undefined,
      NOW,
    );
    expect(ranked.map((match) => match.job.id)).toEqual(["c".repeat(32), "d".repeat(32), "b".repeat(32)]);
    expect(ranked[0]!.matchedSkills).toEqual(["Apex", "Lightning Web Components", "SOQL"]);
    expect(ranked[0]!.missingSkills).toEqual(["Salesforce"]);
    expect(ranked[0]!.score).toBeGreaterThan(ranked[1]!.score);
  });
});

describe("checkbox rule", () => {
  const remoteIndia = { workMode: "remote" as const, inIndia: true, international: false };
  const officeAbroad = { workMode: "office" as const, inIndia: false, international: true };
  const worldwide = { workMode: "remote" as const, inIndia: true, international: true };
  const unclear = { workMode: "unknown" as const, inIndia: false, international: false };

  it("empty groups mean any, but unclear jobs need the opt-in", () => {
    const any = { where: [], how: [], includeUnclear: false };
    expect([remoteIndia, officeAbroad, worldwide].every((facts) => matchesScope(facts, any))).toBe(true);
    expect(matchesScope(unclear, any)).toBe(false);
    expect(matchesScope(unclear, { ...any, includeUnclear: true })).toBe(true);
  });
  it("India + Remote/WFH", () => {
    const choice = { where: ["india"] as const, how: ["remote"] as const, includeUnclear: false };
    expect(matchesScope(remoteIndia, choice)).toBe(true);
    expect(matchesScope(worldwide, choice)).toBe(true);
    expect(matchesScope(officeAbroad, choice)).toBe(false);
  });
  it("International + Office", () => {
    const choice = { where: ["international"] as const, how: ["office"] as const, includeUnclear: false };
    expect(matchesScope(officeAbroad, choice)).toBe(true);
    expect(matchesScope(remoteIndia, choice)).toBe(false);
  });
});

describe("repeated jobs", () => {
  const listed = (id: string, more: Partial<JobRecord>) => job({ id: id.repeat(32), skills: ["apex"], ...more });
  const open = (jobs: JobRecord[]) => dropRepeats(rankJobs(jobs, profile, undefined, NOW));

  it("shows one opening once, whatever city or site it is listed on", () => {
    const matches = open([
      listed("a", { title: "Apex Developer (Remote, India)", company: "Acme Pvt Ltd", source: "himalayas", location: "India" }),
      listed("b", { title: "Apex Developer - Pune", company: "Acme", source: "greenhouse", location: "Pune" }),
      listed("c", { title: "Apex Developer", company: "ACME Inc.", source: "adzuna", location: "Kolkata" }),
    ]);
    expect(matches.map((match) => match.job.id[0])).toEqual(["b"]); // the employer's own posting is the one kept
    expect(matches[0]!.alsoIn!.sort()).toEqual(["India", "Kolkata"]);
  });
  it("keeps jobs that differ in level, field or company", () => {
    const titles = ["Engineer", "Senior Engineer", "Engineer - Backend", "Engineer - Frontend"].map((title, index) => listed("abcd"[index]!, { title }));
    expect(open([...titles, listed("e", { title: "Engineer", company: "Y" })])).toHaveLength(5);
  });
});
