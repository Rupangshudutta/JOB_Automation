import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseAshby, parseGreenhouse, parseLever } from "../src/sources/ats";
import { parseAdzuna, parseArbeitnow, parseHimalayas, parseJobicy, parseRemoteOk } from "../src/sources/boards";
import { getJson } from "../src/sources/http";
import { normalizePosting } from "../src/sources/normalize";
import { SourceError } from "../src/sources/types";

// Real recorded responses that Nana's Python tests already use: one copy, two test suites.
const NANA_FIXTURES = fileURLToPath(new URL("../../Nana/agents/tests/fixtures/", import.meta.url));
const OWN_FIXTURES = fileURLToPath(new URL("./fixtures/", import.meta.url));
const load = (dir: string, name: string): unknown => JSON.parse(readFileSync(dir + name, "utf8"));

describe("ATS boards", () => {
  it("parses Greenhouse and decodes its escaped HTML", async () => {
    const { postings, skipped } = parseGreenhouse(load(NANA_FIXTURES, "greenhouse.json"), "Vercel");
    expect(skipped).toBe(0);
    expect(postings.length).toBeGreaterThan(0);
    const first = postings[0]!;
    expect(first.url).toContain("greenhouse.io/vercel");
    expect(first.location).toBe("Remote - Germany");
    expect(first.descriptionHtml).not.toMatch(/&lt;/);
    const job = await normalizePosting(first);
    expect(job).toMatchObject({ workMode: "remote", inIndia: false, international: true, countries: ["DE"] });
    expect(job.id).toMatch(/^[a-f0-9]{32}$/);
  });

  it("parses Lever with its stated workplace type", async () => {
    const { postings } = parseLever(load(NANA_FIXTURES, "lever.json"), "Palantir");
    const singapore = postings.find((posting) => posting.location?.includes("Singapore"))!;
    expect(singapore.statedMode).toBe("hybrid");
    const job = await normalizePosting(singapore);
    expect(job).toMatchObject({ workMode: "hybrid", workModeInferred: false, countries: ["SG"] });
  });

  it("parses Ashby and skips unlisted jobs", () => {
    const { postings } = parseAshby(load(NANA_FIXTURES, "ashby.json"), "Ashby");
    expect(postings.length).toBeGreaterThan(0);
    expect(postings.every((posting) => posting.url.startsWith("https://jobs.ashbyhq.com/"))).toBe(true);
  });
});

describe("job boards", () => {
  it("parses Remote OK and skips its legal notice", () => {
    const { postings } = parseRemoteOk(load(NANA_FIXTURES, "remoteok.json"));
    expect(postings.length).toBe(3);
    expect(postings.every((posting) => posting.credit.label === "Remote OK" && posting.statedMode === "remote")).toBe(true);
  });

  it("parses Himalayas, keeps applicationLink and reads India restrictions", async () => {
    const { postings } = parseHimalayas(load(NANA_FIXTURES, "himalayas_search.json"));
    const india = postings.find((posting) => posting.restrictions?.includes("India"))!;
    expect(india.applyUrl).toContain("himalayas.app");
    const job = await normalizePosting(india);
    expect(job).toMatchObject({ workMode: "remote", inIndia: true, remoteScope: "countries" });
    expect(job.skills).toContain("salesforce");
  });

  it("parses Adzuna, cleans the title and never invents a missing one", async () => {
    const { postings, skipped } = parseAdzuna(load(OWN_FIXTURES, "adzuna.json"), "in");
    expect(skipped).toBe(1);
    expect(postings.map((posting) => posting.title)).toEqual(["Salesforce Developer", "Frontend Engineer (Remote, India)"]);
    const [developer, frontend] = await Promise.all(postings.map((posting) => normalizePosting(posting)));
    expect(developer).toMatchObject({ workMode: "hybrid", inIndia: true, experienceMin: 2, countries: ["IN"] });
    expect(developer!.url).not.toContain("utm_source");
    expect(developer!.sourceCredit).toEqual({ label: "Jobs by Adzuna", url: "https://www.adzuna.in" });
    expect(frontend).toMatchObject({ workMode: "remote", inIndia: true });
  });
});

describe("boards without a key", () => {
  it("parses Arbeitnow, newest ones only, and keeps an unstated work mode unknown", async () => {
    const item = (title: string, remote: boolean) => ({ slug: title, company_name: "Acme", title, description: "<p>We use TypeScript</p>", remote, url: `https://www.arbeitnow.com/jobs/${title}`, location: "Berlin", created_at: 1_766_000_000 });
    const { postings, skipped } = parseArbeitnow({ data: [item("one", true), { title: "no company" }, item("three", false)] }, 2);
    expect([postings.length, skipped]).toEqual([1, 1]);
    expect(await normalizePosting(postings[0]!)).toMatchObject({ workMode: "remote", countries: ["DE"], skills: ["typescript"], sourceCredit: { label: "Arbeitnow" } });
  });
  it("parses Jobicy's places and entities", async () => {
    const { postings } = parseJobicy({ jobs: [{ id: 7, url: "https://jobicy.com/jobs/7", jobTitle: "R&amp;D Developer", companyName: "Acme", jobGeo: "India,  Europe", jobDescription: "<p>Apex</p>", pubDate: "2026-12-20 10:00:00" }] });
    expect(postings[0]).toMatchObject({ title: "R&D Developer", postedAt: Date.UTC(2026, 11, 20, 10), credit: { label: "Jobicy" } });
    expect(await normalizePosting(postings[0]!)).toMatchObject({ workMode: "remote", inIndia: true, international: true });
  });
});

describe("polite HTTP client", () => {
  const answer = (status: number, body = "{}") => async () => new Response(body, { status });
  it("separates blocked and gone from other errors", async () => {
    await expect(getJson(answer(403), "https://a.test/x")).rejects.toMatchObject({ kind: "blocked" });
    await expect(getJson(answer(429), "https://a.test/x")).rejects.toMatchObject({ kind: "blocked" });
    await expect(getJson(answer(404), "https://a.test/x")).rejects.toMatchObject({ kind: "gone" });
    await expect(getJson(answer(500), "https://a.test/x")).rejects.toBeInstanceOf(SourceError);
    await expect(getJson(answer(200, "not json"), "https://a.test/x")).rejects.toThrow(/valid JSON/);
  });
});
