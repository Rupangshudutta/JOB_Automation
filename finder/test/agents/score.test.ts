import { describe, expect, it } from "vitest";
import { buildContent, type TailorDraft } from "../../src/agents/draft";
import { FactStoreSchema, factLines, type FactStore } from "../../src/agents/facts";
import { cleanKeywords, jobBrief, jobParts, type JobKeyword } from "../../src/agents/job";
import { addWording, scoreResume } from "../../src/agents/score";
import { skillKey, supports } from "../../src/agents/terms";
import { ASHA, ashaDraft } from "./people";

const FACTS: FactStore = FactStoreSchema.parse({
  contact: { name: "Asha Rao", phone: "+91 98765 43210", email: "asha@example.com" },
  summary: "Salesforce Developer.",
  skillGroups: [{ category: "Salesforce", skills: ["Apex", "LWC"] }],
  education: [{ degree: "B.Tech", institution: "KU" }],
  entries: [{ id: "j1", kind: "job", title: "Salesforce Developer", organization: "Acme", start: "2024-01", groups: [
    { id: "g", bullets: [{ id: "b1", text: "Built Apex triggers." }, { id: "b2", text: "Tested REST endpoints for partners." }] },
  ] }],
});
const draft = (...bullets: [string, string][]): TailorDraft => ({
  summary: "Salesforce Developer.", skillsFirst: [], entries: [{ entryId: "j1", bullets: bullets.map(([sourceId, text]) => ({ sourceId, text })) }],
});
const FULL = draft(["b1", "Built Apex triggers."], ["b2", "Tested REST endpoints for partners."]);
const must = (...terms: string[]): JobKeyword[] => terms.map((term) => ({ term, must: true }));
const score = (from: TailorDraft, keywords: JobKeyword[], facts = FACTS, title = "Apex Developer") =>
  scoreResume(addWording(buildContent(from, facts), facts, keywords, title), facts, keywords, title);

describe("the score", () => {
  it("is 100 when the resume has everything the job names", () => expect(score(FULL, must("Apex", "Lightning Web Components")).score).toBe(100));

  it("stays well below 98 without a required skill, and loses less for a nice-to-have", () => {
    const required = score(FULL, must("Apex", "Kafka"));
    const optional = score(FULL, [...must("Apex"), { term: "Kafka", must: false }]);
    expect(required.missing).toEqual(["Kafka"]);
    expect(required.score).toBeLessThan(optional.score);
    expect(optional.score).toBeLessThan(98);
  });

  it("counts a skill that is being learned for half", () => {
    const facts = (more: object) => ({ ...FACTS, confirmed: [{ skill: "Kafka", detail: null, ...more }] });
    const of = (more: object) => score(FULL, must("Apex", "Kafka"), facts(more) as FactStore);
    const [no, learning, yes] = [of({ has: false }), of({ has: false, learning: true }), of({ has: true })];
    expect(yes.parts.keywords - learning.parts.keywords).toBeCloseTo(learning.parts.keywords - no.parts.keywords);
    expect(learning).toMatchObject({ covered: ["Apex"], learning: ["Kafka"], missing: [] });
    expect([no.missing, yes.learning]).toEqual([["Kafka"], []]);
  });

  it("is lower when a skill is only listed although the resume shows it in use", () => {
    const report = score(draft(["b2", "Tested REST endpoints for partners."]), must("Apex"));
    expect(report).toMatchObject({ score: 90, onlyListed: ["Apex"], missing: [] });
  });

  it("counts a confirmed skill, with the person's own words added unchanged", () => {
    const facts = { ...FACTS, confirmed: [{ skill: "Kafka", has: true, detail: "Ran Kafka at Acme." }, { skill: "Go", has: false, detail: null }, { skill: "Flow", has: true, detail: "Built approval steps." }] };
    const content = buildContent(FULL, facts);
    expect(content.additional).toEqual(["Ran Kafka at Acme.", "Flow: Built approval steps."]);
    expect(JSON.stringify(content.skillGroups)).not.toContain('"Go"');
    expect(score(FULL, must("Kafka"), facts).score).toBe(100);
  });
});

describe("what the resume supports", () => {
  it.each([
    ["Lightning Web Components", true], // LWC in the resume: another spelling of the same tool
    ["RESTful services", true], // "Tested REST endpoints" has the word that carries the meaning
    ["REST testing", true],
    ["Kafka", false],
    ["Java", false],
    ["partner management", false], // one of the two words is not enough
  ])("%s: %s", (term, mine) => expect(supports(term, factLines(FACTS))).toBe(mine));

  it("adds the posting's wording only for those", () => {
    const content = addWording(buildContent(FULL, FACTS), FACTS, must("RESTful services", "Kafka"), "Developer");
    expect(content.skillGroups.at(-1)).toEqual({ category: "Related", skills: ["RESTful services"] });
  });

  it("knows one skill by one key", () => {
    expect(skillKey("Kafka")).toBe(skillKey("kafka tools"));
    expect(skillKey("CI/CD pipelines")).toBe(skillKey("ci/cd pipeline"));
    expect(skillKey("Java")).not.toBe(skillKey("JavaScript"));
  });
});

describe("the finished resume", () => {
  it("keeps the resume's order and each bullet's own line for comparing", () => {
    const content = buildContent(ashaDraft(), ASHA);
    const bullets = content.entries[0]!.groups[0]!.bullets;
    expect(bullets.map((bullet) => [bullet.sourceId, bullet.changed])).toEqual([["j1g1b3", true], ["j1g1b1", true], ["j1g1b2", false]]);
    expect(bullets[0]!.sourceText).toBe("Wrote SOQL queries within governor limits.");
    expect(content.skillGroups[0]!.skills.slice(0, 2)).toEqual(["SOQL", "Apex"]);
    expect(JSON.stringify(content)).not.toContain("asha@example.com");
  });
});

describe("the job's keywords", () => {
  it("must really be in the posting, and each skill is kept once", () => {
    const found = must("Apex", "apex", "Rust", "Strong communication skills", "development", "CI/CD pipelines", "JS", "JavaScript");
    const job = { title: "Apex Developer", description: "Apex development, CI/CD pipelines, JS and LWC. JavaScript helps. Strong communication skills." };
    expect(cleanKeywords(found, ["LWC", "Docker"], job).map((item) => item.term)).toEqual(["Apex", "CI/CD pipelines", "JS", "LWC"]);
  });
});

describe("a long posting", () => {
  const posting = `We are Globex.\n${"Our story is long. ".repeat(60)}\nWhat you'll do\n- Build triggers\nRequirements:\n- 3 years of Apex\n- Experience with LWC.\nBenefits\nLunch`;
  it("is split by its own headings", () => {
    const parts = jobParts(posting);
    expect(parts.duties).toBe("What you'll do\n- Build triggers");
    expect(parts.requirements).toBe("Requirements:\n- 3 years of Apex\n- Experience with LWC.");
    expect(parts.other).toContain("Lunch");
  });
  it("keeps the requirements when it has to be cut", () => {
    expect(jobBrief(posting, 120)).toMatch(/^Requirements:[\s\S]*Build triggers/);
    expect(jobBrief("Short posting", 120)).toBe("Short posting");
  });
});
