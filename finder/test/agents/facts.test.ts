import { describe, expect, it } from "vitest";
import { checkAgainstText, describeProblem, factLines, normalize, parseContact, RawResumeSchema, redact, toFactStore, type RawResume } from "../../src/agents/facts";

const RESUME = `Asha Rao
Salesforce Developer | Apex, LWC
Kolkata, India | +91 98765 43210 | asha.rao@example.com
https://www.linkedin.com/in/asha-rao/
PROFESSIONAL SUMMARY
Salesforce Developer with one year of experience.
TECHNICAL SKILLS
Salesforce: Apex, SOQL
PROFESSIONAL EXPERIENCE
Salesforce Developer Sept 2025 – Present
Acme Pvt Ltd, Kolkata, India
• Built Goal Seek, which back-solves a target quote total through
discount or custom price (Apex).
• Cut PDF generation from about 12 s to 1 s.
EDUCATION
B.Tech Computer Science 2021 – 2025
`;
const BULLETS = [
  "Built Goal Seek, which back-solves a target quote total through discount or custom price (Apex).",
  "Cut PDF generation from about 12 s to 1 s.",
];
const raw = (bullets: string[], more: Partial<RawResume> = {}): RawResume =>
  RawResumeSchema.parse({
    headline: "Salesforce Developer | Apex, LWC",
    summary: "Salesforce Developer with one year of experience.",
    skillGroups: [{ category: "Salesforce", skills: ["Apex", "SOQL"] }],
    entries: [{ kind: "job", title: "Salesforce Developer", organization: "Acme Pvt Ltd", dates: "Sept 2025 – Present", start: "2025-09", groups: [{ bullets }] }],
    ...more,
  });

describe("contact details", () => {
  it("are read by code and removed before an AI sees the text", () => {
    const contact = parseContact(RESUME);
    expect(contact).toEqual({
      name: "Asha Rao", location: "Kolkata, India", phone: "+91 98765 43210", email: "asha.rao@example.com", links: ["https://www.linkedin.com/in/asha-rao/"],
    });
    const cleaned = redact(RESUME, contact);
    for (const secret of ["Asha Rao", "asha.rao@example.com", "98765", "linkedin"]) expect(cleaned).not.toContain(secret);
    expect(cleaned).toContain("2021 – 2025"); // a date range is not a phone number
  });

  it("finds the name when the resume opens with something else", () => {
    expect(parseContact("RESUME\nSenior Accountant\nMeera Iyer\nmeera@example.com").name).toBe("Meera Iyer");
  });

  it("removes a name in capitals and links without https", () => {
    const text = "Meera Iyer\nmeera@example.com | linkedin.com/in/meera | github.com/meera\nMEERA IYER, page 2";
    expect(redact(text, parseContact(text))).toBe("[name]\n[email] | [link] | [link]\n[name], page 2");
  });

  it("says so when there is no text", () => {
    expect(() => parseContact(" \n ")).toThrow("scanned image");
  });
});

describe("the word-for-word check", () => {
  it("passes a faithful result", () => expect(checkAgainstText(raw(BULLETS), RESUME)).toEqual([]));

  it("names the one value that was changed, and the line it should have been, so only that one has to be redone", () => {
    const problems = checkAgainstText(raw([BULLETS[0]!, "Cut PDF generation from about 12 s to 0.5 s."]), RESUME);
    expect(problems).toEqual([
      { kind: "changed", what: "bullet", path: "entries.0.groups.0.bullets.1", value: "Cut PDF generation from about 12 s to 0.5 s." },
      { kind: "missing", what: "bullet", path: "", value: BULLETS[1] },
    ]);
    expect(describeProblem(problems[0]!)).toContain("not in the resume word for word");
  });

  it("catches a lost bullet", () => {
    const problems = checkAgainstText(raw(BULLETS.slice(0, 1)), RESUME);
    expect(problems.map((problem) => [problem.kind, problem.value])).toEqual([["missing", BULLETS[1]]]);
  });

  it("does not take part of a word for the whole one", () => {
    const text = "Skills: JavaScript, C++";
    const skills = (names: string[]) => checkAgainstText(raw([], { headline: null, summary: "", entries: [], skillGroups: [{ category: "", skills: names }] }), text);
    expect(skills(["JavaScript", "C++"])).toEqual([]);
    expect(skills(["Java", "C#"]).map((problem) => problem.value)).toEqual(["Java", "C#"]);
  });

  it("accepts a word that the PDF split over two lines", () => {
    expect(checkAgainstText(raw(["Led the development of the billing module."], { headline: null, summary: "", skillGroups: [], entries: [
      { kind: "project", title: "Billing", organization: null, location: null, dates: null, start: null, groups: [{ name: null, subtitle: null, bullets: ["Led the development of the billing module."] }] },
    ] }), "Billing\n• Led the develop-\nment of the billing module.")).toEqual([]);
  });

  it("does not report a contact line with a dash as a lost bullet", () => {
    const text = "Asha Rao\n- asha.rao@example.com\n• Cut PDF generation from about 12 s to 1 s.";
    const cleaned = redact(text, parseContact(text));
    expect(checkAgainstText(raw([BULLETS[1]!], { headline: null, summary: "", skillGroups: [], entries: [] }), cleaned).map((problem) => problem.value)).toEqual([BULLETS[1]]);
  });
});

describe("the fact store", () => {
  it("gives every line a stable id and leaves contact details out of the facts", () => {
    const facts = toFactStore(raw(BULLETS), parseContact(RESUME));
    expect(facts.entries[0]!.groups[0]!.bullets.map((bullet) => bullet.id)).toEqual(["j1g1b1", "j1g1b2"]);
    expect(factLines(facts).join("\n")).not.toMatch(/Asha|98765|example\.com/);
  });

  it("counts a confirmed skill as a fact only when the answer was yes", () => {
    const facts = { ...toFactStore(raw(BULLETS), parseContact(RESUME)), confirmed: [{ skill: "Kafka", has: true, detail: "Ran it at Acme." }, { skill: "Go", has: false, detail: null }] };
    expect(factLines(facts)).toEqual(expect.arrayContaining(["Kafka", "Ran it at Acme."]));
    expect(factLines(facts)).not.toContain("Go");
  });

  it("compares text without line breaks, bullets, dashes and accents joined by the PDF", () => {
    expect(normalize("through\ndiscount – (Apex).")).toBe("through discount apex");
    expect(normalize("eﬃcient José")).toBe("efficient josé");
  });
});
