import { describe, expect, it } from "vitest";
import { checkDraft, numbersIn, unknownNames, unsupportedClaims } from "../../src/agents/truth";
import { untouchedDraft } from "../../src/agents/draft";
import { factLines } from "../../src/agents/facts";
import { ASHA, ashaDraft, MEERA, TODAY } from "./people";

const check = (draft = ashaDraft(), posting = "") => checkDraft(draft, ASHA, { today: TODAY, posting });
const oneBullet = (sourceId: string, text: string) => ashaDraft({ entries: [{ entryId: "j1", bullets: [{ sourceId, text }] }] });

describe("a tailored resume", () => {
  it("passes when it says only what the resume says", () => expect(check()).toEqual([]));

  it.each([ASHA, MEERA])("passes when nothing was changed ($contact.name)", (facts) => {
    expect(checkDraft(untouchedDraft(facts), facts, { today: TODAY })).toEqual([]);
  });

  it.each([
    ["Salesforce Developer with 5 years of Apex experience.", "claims 5 years"],
    ["Salesforce Developer with five years of Apex experience.", "claims 5 years"],
    ["Certified Platform Developer skilled in Apex.", "claims a certification"],
    ["Experienced with Salesforce CPQ (SBQQ) and Apex.", "SBQQ"],
    ["Salesforce Developer who knows AWS and Apex.", "mentions AWS"],
    ["Salesforce Developer who knows Airbyte and Apex.", "mentions Airbyte"], // no dictionary has this one
    ["Salesforce Developer who knows dbt and Apex.", "mentions dbt"],
    ["", "summary is empty"],
  ])("is rejected for the summary %j", (summary, expected) => {
    expect(check(ashaDraft({ summary })).join("\n")).toContain(expected);
  });

  it("is rejected for a skill that is not on the list", () => {
    expect(check(ashaDraft({ skillsFirst: ["Apex", "MuleSoft"] }))).toContain('skill "MuleSoft" is not in your skills list');
  });

  it.each([
    ["Cut PDF generation from 20 s to 1 s.", "20"],
    ["Cut PDF generation by 12%.", "12%"],
    ["Cut PDF generation from 12 s to 1 s for three teams.", "3"],
  ])("is rejected for a changed number: %s", (text, number) => {
    expect(check(oneBullet("j1g1b2", text)).join("\n")).toContain(`has ${number}, which its own line`);
  });

  it("is rejected when a bullet points at the wrong line, or at one line twice", () => {
    const problems = check(ashaDraft({ entries: [{ entryId: "j1", bullets: [
      { sourceId: "j1g1b9", text: "Led a team of five." },
      { sourceId: "p2g1b1", text: "Built an Angular and TypeScript app." },
      { sourceId: "j1g1b1", text: "Built the approval workflow." },
      { sourceId: "j1g1b1", text: "Built the approval workflow again." },
    ] }] })).join("\n");
    expect(problems).toContain("j1g1b9 does not point");
    expect(problems).toContain("p2g1b1 does not point");
    expect(problems).toContain("j1g1b1 is used twice");
  });

  it("cannot hide a job, but may drop a project", () => {
    expect(check().join()).not.toContain("Side Project");
    expect(check(ashaDraft({ entries: [{ entryId: "p2", bullets: [{ sourceId: "p2g1b1", text: "Built an Angular app." }] }] })).join("\n")).toContain("jobs cannot be hidden");
    expect(check(ashaDraft({ entries: [{ entryId: "j1", bullets: [] }] })).join("\n")).toContain("jobs cannot be hidden");
  });

  it("is rejected when it names a tool only the posting has, even as a sentence's first word", () => {
    const posting = "You will move data with Airbyte. Knowledge of Airbyte is a must.";
    const draft = oneBullet("j1g1b3", "Airbyte jobs and SOQL queries within governor limits.");
    expect(check(draft, posting).join("\n")).toContain("mentions Airbyte");
    expect(check(oneBullet("j1g1b3", "Knowledge of SOQL queries within governor limits."), posting)).toEqual([]);
  });
});

describe("numbers", () => {
  it("are the same however they are written, and 12% is not 12", () => {
    expect(numbersIn("1,200 users")).toEqual(numbersIn("1.2k users"));
    expect(numbersIn("two teams")).toEqual(numbersIn("2 teams"));
    expect(numbersIn("12 percent")).toEqual(numbersIn("12%"));
    expect(numbersIn("12%")).not.toEqual(numbersIn("12"));
  });
  it("inside a name are part of the name", () => expect(numbersIn("B2B, ES6 and S3")).toEqual(new Set()));
});

describe("names", () => {
  const known = "Built REST endpoints in Node.js. Reported numbers from Tally Prime.";
  it.each([
    ["Built an API in Node.js for HR.", []], // short names that every resume uses
    ["Reports from Tally Prime were delivered with Excel at month end.", ["Excel"]],
    ["Teams excel with swift reports.", []], // everyday English, not Excel and Swift
    ["Reported numbers from SAP and Zoho Books.", ["SAP", "Zoho", "Books"]],
    ["Used NodeJS every day.", []],
    ["Built pipelines with kafka.", ["Kafka"]],
    ["Prepared accounts under IFRS.", ["IFRS"]],
  ])("in %j that the resume does not have: %j", (text, expected) => expect(unknownNames(text, known)).toEqual(expected));

  it("in ordinary rewording of the same facts are none", () => {
    const facts = factLines(ASHA).join("\n");
    expect(unknownNames("Results-driven Salesforce Developer. Built Lightning components (LWC) and Quote Approval workflows, improving UX within Governor Limits.", facts)).toEqual([]);
    expect(unknownNames("Expert in GST Returns, Tally and Bank Reconciliation with MS Excel.", factLines(MEERA).join("\n"))).toEqual([]);
  });
});

describe("free text", () => {
  it("may quote the job title and the company when they are allowed", () => {
    const text = "I would like to join Globex as a Cloud Architect.";
    expect(unsupportedClaims("the email", text, ASHA, { today: TODAY }).join()).toContain("Globex");
    expect(unsupportedClaims("the email", text, ASHA, { today: TODAY, allowed: "Cloud Architect Globex" })).toEqual([]);
  });
});
