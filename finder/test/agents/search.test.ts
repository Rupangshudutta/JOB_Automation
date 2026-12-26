import { describe, expect, it } from "vitest";
import { SearchIndex } from "../../src/agents/bm25";
import { outline, pickBullets, toFactLines, toPastAnswer } from "../../src/agents/evidence";
import type { FactStore } from "../../src/agents/facts";
import { MAX_TOOL_CALLS, ToolBox, toolSpecs, type ToolContext } from "../../src/agents/tools";
import { ASHA, ashaDraft, MEERA } from "./people";

const ids = (hits: { doc: { id: string } }[]): string[] => hits.map((hit) => hit.doc.id);

describe("BM25", () => {
  const index = new SearchIndex(toFactLines(MEERA));
  it("puts the line about the question first", () => {
    expect(ids(index.search("GST filing"))[0]).toBe("j1g1b2");
    expect(ids(index.search("supplier invoice matching"))[0]).toBe("j2g1b1");
  });
  it("finds a skill by its other name", () => expect(ids(new SearchIndex(toFactLines(ASHA)).search("Lightning Web Components"))).toContain("j1g1b1"));
  it("counts a rare word for more than a common one", () => {
    const docs = ["apex tests", "apex triggers", "apex kafka"].map((text, id) => ({ id: String(id), text }));
    expect(ids(new SearchIndex(docs).search("apex kafka"))[0]).toBe("2");
  });
  it("lets a required word count double", () => {
    const docs = [{ id: "a", text: "payroll" }, { id: "b", text: "audit" }];
    expect(ids(new SearchIndex(docs).search([{ text: "payroll", weight: 1 }, { text: "audit", weight: 2 }]))).toEqual(["b", "a"]);
  });
  it("returns nothing when nothing fits, and works with no lines at all", () => {
    expect(index.search("underwater welding")).toEqual([]);
    expect(index.search("of the and")).toEqual([]);
    expect(new SearchIndex([]).search("anything")).toEqual([]);
  });
});

describe("what the AI reads", () => {
  it("is the best lines, with every job still there", () => {
    const picked = pickBullets(MEERA, [{ term: "GST", must: true }], "Accountant", 1);
    expect(picked.map((line) => line.id)).toEqual(["j1g1b1", "j1g1b2", "j1g1b3", "j2g1b1"]);
    expect(outline(MEERA.entries)).toEqual(["j1: Senior Accountant at Kaveri Mills", "j2: Accounts Executive at Nandi Traders"]);
  });
  it("leaves out a skill the person said no to", () => {
    const facts: FactStore = { ...MEERA, confirmed: [{ skill: "SAP", has: false, detail: null }, { skill: "Zoho Books", has: true, detail: "Two clients in 2023." }] };
    const text = toFactLines(facts).map((line) => line.text).join("\n");
    expect(text).toContain("Zoho Books: Two clients in 2023.");
    expect(text).not.toContain("SAP");
  });
});

describe("the tools", () => {
  const context: ToolContext = {
    facts: ASHA,
    answers: [toPastAnswer("1", "What is your notice period?", "30 days"), toPastAnswer("2", "Why do you want to leave?", "Growth")],
    job: { title: "Salesforce Developer", company: "Globex", description: "Requirements\n- Apex and SOQL\nBenefits\nLunch" },
    keywords: [{ term: "Apex", must: true }, { term: "SOQL", must: true }],
  };
  const box = (maxCalls?: number) => new ToolBox(context, ["search_resume", "search_answers", "read_job", "check_draft", "score_resume", "ask_person"], maxCalls);

  it("look up the resume, earlier answers and the posting", () => {
    expect(box().call("search_resume", { query: "SOQL" })).toMatchObject({ ok: true, value: expect.arrayContaining([expect.objectContaining({ id: "j1g1b3" })]) });
    expect(box().call("search_answers", { query: "notice period" })).toEqual({ ok: true, value: [{ question: "What is your notice period?", answer: "30 days" }] });
    expect(box().call("read_job", { part: "requirements" })).toEqual({ ok: true, value: "Requirements\n- Apex and SOQL" });
    expect(box().call("read_job", {})).toEqual({ ok: true, value: context.job.description });
    expect(box().call("read_job", { part: "duties" })).toMatchObject({ value: expect.stringContaining("no such part") });
  });

  it("never score a draft with an invented skill", () => {
    expect(box().call("score_resume", { draft: ashaDraft() })).toMatchObject({ ok: true, value: { missing: [] } });
    expect(box().call("score_resume", { draft: ashaDraft({ summary: "Developer in Apex, SOQL and AWS." }) })).toMatchObject({ value: { score: 0, problems: [expect.stringContaining("AWS")] } });
  });

  it("stop the step when the person has to be asked", () => {
    expect(box().call("ask_person", { question: "Have you used Kafka?" })).toEqual({ ok: true, ask: { question: "Have you used Kafka?", why: "" } });
  });

  it("answer a wrong call with a sentence, and stop at the limit", () => {
    const tools = box();
    expect(tools.call("delete_everything", {})).toMatchObject({ ok: false, error: expect.stringContaining("no tool called") });
    expect(tools.call("read_job", { part: "salary" })).toMatchObject({ ok: false, error: expect.stringContaining("part") });
    expect(tools.call("read_job", null)).toMatchObject({ ok: false });
    for (let call = 3; call < MAX_TOOL_CALLS; call++) tools.call("search_resume", { query: "Apex" });
    expect(tools.callsLeft).toBe(0);
    expect(tools.call("search_resume", { query: "Apex" })).toMatchObject({ ok: false, error: expect.stringContaining("No tool calls are left") });
  });

  it("only offer what an agent was given", () => {
    expect(new ToolBox(context, ["read_job"]).call("ask_person", { question: "Anything?" })).toMatchObject({ ok: false });
    const [spec] = toolSpecs(["read_job"]);
    expect(spec).toMatchObject({ name: "read_job", parameters: { type: "object", properties: { part: { enum: ["all", "requirements", "duties", "other"] } } } });
  });
});
