/** A posting someone pasted: what Nana takes from it, and what it leaves out. */
import { describe, expect, it } from "vitest";
import { guessPosting, ownPart, PastedJobSchema, readPasted, whatIsMissing } from "../src/core/pasted";
import type { CandidateProfile } from "../src/core/types";

const NOW = Date.UTC(2026, 11, 28);
const BODY = "About the job\nWe look for someone who builds in Apex and Lightning Web Components.\nYou will review code, talk to the people who use it, and keep our Salesforce org healthy.\nGood to have: Salesforce CPQ.";
const LINKEDIN = `Initech logo\nInitech\nShare\nShow more options\nSalesforce Developer\nKolkata, West Bengal, India · 2 days ago · Over 100 applicants\nHybrid\nFull-time\nEasy Apply\nSave\n${BODY}\nSimilar jobs\nKubernetes Engineer\nHooli`;
const NAUKRI = `Salesforce Developer\nInitech Technologies India\n4.1\n120 Reviews\n2 - 5 years\nNot Disclosed\nKolkata\nPosted: 2 days ago\nApplicants: 100+\nRegister to apply\nLogin to apply\n${BODY}`;
const PROFILE: CandidateProfile = { headline: "Salesforce Developer", targetRoles: ["Salesforce Developer"], skills: ["Apex", "Lightning Web Components"].map((name) => ({ name, evidence: "" })), totalYears: 3, seniority: "mid", homeCountry: "IN" };
const pasted = (text: string, more = {}) => ({ text, url: "https://www.linkedin.com/jobs/view/1", ...guessPosting(text), ...more });

describe("the first guess", () => {
  it("knows how LinkedIn and Naukri begin", () => {
    expect(guessPosting(LINKEDIN)).toEqual({ title: "Salesforce Developer", company: "Initech", location: "Kolkata, West Bengal, India" });
    expect(guessPosting(NAUKRI)).toEqual({ title: "Salesforce Developer", company: "Initech Technologies India", location: "Kolkata" });
  });
  it("stays empty when nothing looks like a title", () => expect(guessPosting("We are growing.\nJoin us.")).toEqual({ title: "", company: "", location: "" }));
});

describe("reading it", () => {
  it("takes the facts and the score from this job alone", () => {
    const job = readPasted(pasted(LINKEDIN), PROFILE, undefined, NOW);
    expect(PastedJobSchema.parse(job)).toEqual(job);
    expect(job).toMatchObject({ title: "Salesforce Developer", company: "Initech", workMode: "hybrid", experienceMin: null });
    expect(job.fit.matched.sort()).toEqual(["Apex", "Lightning Web Components"]);
    expect(job.fit.missing).not.toContain("Kubernetes"); // it stands under "Similar jobs"
    expect(job.description).toBe(BODY); // no "Share" or "Easy Apply", and nothing after it
    expect(job.fit.score).toBeGreaterThan(60);
  });
  it("reads Naukri's years", () => expect(readPasted(pasted(NAUKRI), PROFILE, undefined, NOW).experienceMin).toBe(2));
  it("drops nothing above the description when a sentence stands there", () => {
    const text = `Salesforce Developer\nInitech\nInitech builds software for hospitals in nine countries, and every nurse who opens it in the morning depends on it.\n${BODY}`;
    expect(readPasted(pasted(text), PROFILE, undefined, NOW).description).toBe(text);
  });
  it("keeps every line of the posting itself", () => expect(ownPart(BODY)).toBe(BODY));
});

it("says what is missing, one thing at a time", () => {
  const good = pasted(LINKEDIN);
  expect(whatIsMissing(good)).toBeNull();
  expect(whatIsMissing({ ...good, text: "Salesforce Developer" })).toContain("whole posting");
  expect(whatIsMissing({ ...good, text: "Apex ".repeat(5000) })).toContain("more than 20,000");
  expect(whatIsMissing({ ...good, company: " " })).toContain("job title and the company");
  for (const url of ["", "linkedin.com/jobs/1", "http://a.test", "javascript:alert(1)"]) expect(whatIsMissing({ ...good, url })).toContain("link");
});
