/** The resume reader, the keyword reader and the question asker, with a stand-in for the AI. */
import type { ZodType } from "zod";
import { describe, expect, it } from "vitest";
import { Budgeted, BudgetError, type Ai } from "../../src/agents/ai";
import { factLines, parseContact, toFactStore, type RawResume } from "../../src/agents/facts";
import type { Job } from "../../src/agents/job";
import { missingSkills, openQuestions, skillsInRequest, withAnswers, type SkillAnswer } from "../../src/agents/questions";
import { readJob, readWithoutAi } from "../../src/agents/read-job";
import { addBullet, closestText, MAX_ROUNDS, mend, readResume, TooLongError } from "../../src/agents/read-resume";
import { ASHA, MEERA } from "./people";

const RESUME = `Meera Iyer
Pune | meera@example.com | +91 98200 12345
Senior Accountant
Accountant with 6 years in manufacturing finance.
SKILLS
Finance: Tally Prime, GST returns, Excel
EXPERIENCE
Senior Accountant, Kaveri Mills  Apr 2022 - Present
• Closed the books for 3 plants within 5 working
days each month.
• Filed GST returns for all plants with no late fee in 24 months.
• Trained two junior accountants on Tally Prime.
Accounts Executive, Nandi Traders  Jun 2020 - Mar 2022
• Matched 400 supplier invoices a month against bank statements in Excel.
LANGUAGES
• English, Marathi and Hindi
EDUCATION
B.Com, Mysore University
`;
const contact = parseContact(RESUME);
const CLOSED = "Closed the books for 3 plants within 5 working days each month.";
const FILED = "Filed GST returns for all plants with no late fee in 24 months.";
const TRAINED = "Trained two junior accountants on Tally Prime.";

const answer = (first: string[] = [CLOSED, FILED, TRAINED], more: Partial<RawResume> = {}) => ({
  headline: "Senior Accountant", summary: "Accountant with 6 years in manufacturing finance.",
  skillGroups: [{ category: "Finance", skills: ["Tally Prime", "GST returns", "Excel"] }],
  entries: [
    { kind: "job", title: "Senior Accountant", organization: "Kaveri Mills", dates: "Apr 2022 - Present", start: "2022-04", groups: [{ name: null, subtitle: null, bullets: first }] },
    { kind: "job", title: "Accounts Executive", organization: "Nandi Traders", dates: "Jun 2020 - Mar 2022", start: "2020-06", groups: [{ bullets: ["Matched 400 supplier invoices a month against bank statements in Excel."] }] },
  ],
  education: [{ degree: "B.Com", institution: "Mysore University" }], ...more,
});

/** Gives these answers in turn, the last one again and again, and keeps every question. */
class StandIn implements Ai {
  readonly asked: string[] = [];
  constructor(private readonly answers: unknown[], private readonly context: number | null = null) {}
  get local(): boolean {
    return this.context !== null;
  }
  contextTokens = (): Promise<number | null> => Promise.resolve(this.context);
  completeJson<T>(_system: string, user: string, schema: ZodType<T>): Promise<T> {
    this.asked.push(user);
    const next = this.answers.length > 1 ? this.answers.shift() : this.answers[0];
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(schema.parse(next));
  }
}
const bulletsOf = (raw: RawResume): string[] => raw.entries[0]!.groups[0]!.bullets;
const onlyLanguages = [{ kind: "missing", what: "bullet", path: "", value: "English, Marathi and Hindi" }];

describe("the resume reader", () => {
  it("needs one round for a faithful copy, and never shows the AI who the person is", async () => {
    const ai = new StandIn([answer()]);
    const result = await readResume(ai, RESUME, contact);
    expect(result).toMatchObject({ rounds: 1, problems: onlyLanguages }); // no job to put the languages under, so the person decides
    expect(result.tokens).toBeGreaterThan(100);
    expect(ai.asked).toHaveLength(1);
    for (const secret of ["Meera", "meera@", "98200"]) expect(ai.asked[0]).not.toContain(secret);
  });

  it("puts a reworded line back into the resume's own words without asking again", async () => {
    const ai = new StandIn([answer(["Closed books for 3 plants within five working days each month.", FILED, TRAINED])]);
    const { raw, rounds } = await readResume(ai, RESUME, contact);
    expect(bulletsOf(raw)).toEqual([CLOSED, FILED, TRAINED]);
    expect([rounds, ai.asked.length]).toEqual([1, 1]);
  });

  it("puts a lost bullet back in its place, with the line it runs on to", async () => {
    expect(bulletsOf((await readResume(new StandIn([answer([FILED, TRAINED])]), RESUME, contact)).raw)).toEqual([CLOSED, FILED, TRAINED]);
    expect(bulletsOf((await readResume(new StandIn([answer([CLOSED, FILED])]), RESUME, contact)).raw)).toEqual([CLOSED, FILED, TRAINED]);
  });

  it("asks again only about what is still wrong, and drops a skill the resume does not have", async () => {
    const invented = answer(undefined, { skillGroups: [{ category: "Finance", skills: ["Tally Prime", "SAP", "Excel"] }] });
    const ai = new StandIn([invented, { fixes: [{ number: 1, text: null }] }]);
    const { raw, rounds, problems } = await readResume(ai, RESUME, contact);
    expect(raw.skillGroups[0]!.skills).toEqual(["Tally Prime", "Excel"]);
    expect([rounds, problems]).toEqual([2, onlyLanguages]);
    expect(ai.asked[1]).toMatch(/VALUES:\n1\. skill: SAP$/);
  });

  it("stops after three rounds and leaves the rest to the person", async () => {
    const wrong = "Led a team of forty across nine countries.";
    const ai = new StandIn([answer([CLOSED, FILED, TRAINED, wrong]), { fixes: [{ number: 1, text: wrong }, { number: 9, text: "x" }] }]);
    const { problems, rounds } = await readResume(ai, RESUME, contact);
    expect([rounds, ai.asked.length]).toEqual([MAX_ROUNDS, MAX_ROUNDS]);
    expect(problems).toContainEqual({ kind: "changed", what: "bullet", path: "entries.0.groups.0.bullets.3", value: wrong });
  });

  it("does not believe the AI that a whole bullet can go", async () => {
    const wrong = "Led a team of forty across nine countries.";
    const { problems } = await readResume(new StandIn([answer([CLOSED, FILED, TRAINED, wrong]), { fixes: [{ number: 1, text: null }] }]), RESUME, contact);
    expect(problems.map((problem) => problem.value)).toContain(wrong);
  });

  it("takes out a start date and a place that the resume does not give", () => {
    const raw = answer().entries as RawResume["entries"];
    const { raw: mended } = mend({ ...answer(), certifications: [], entries: [{ ...raw[0]!, start: "2017-04", location: "Mumbai" }, raw[1]!] } as RawResume, RESUME);
    expect(mended.entries.map((entry) => [entry.start, entry.location])).toEqual([[null, null], ["2020-06", null]]);
  });

  it("says before it starts when the model is too small", async () => {
    const ai = new StandIn([answer()], 1500);
    await expect(readResume(ai, RESUME, contact)).rejects.toThrow(TooLongError);
    expect(ai.asked).toEqual([]);
  });

  it("gives facts that every later step can use, once the person has settled the rest", async () => {
    const { raw } = await readResume(new StandIn([answer()]), RESUME, contact);
    const facts = toFactStore(raw, contact);
    expect(factLines(facts)).toContain(CLOSED);
    expect(bulletsOf(addBullet(raw, 0, "Something the person typed.", RESUME)).at(-1)).toBe("Something the person typed.");
  });
});

it("finds the same line in other words, and nothing when there is none", () => {
  expect(closestText("Trained 2 junior accountants on Tally Prime", RESUME)).toBe(TRAINED);
  expect(closestText("Negotiated prices with twelve suppliers in Asia", RESUME)).toBeNull();
  expect(closestText("SAP", RESUME)).toBeNull();
});

it("a budget stops the next question, not the one that was paid for", async () => {
  const ai = new Budgeted(new StandIn([answer()]), 60);
  await ai.completeJson("a".repeat(90), "b".repeat(30), { parse: (value: unknown) => value } as never);
  await expect(ai.completeJson("a".repeat(90), "b", {} as never)).rejects.toThrow(BudgetError);
});

describe("the keyword reader", () => {
  const long = "Our plants make steel parts. ".repeat(180);
  const job: Job = { title: "Accountant", company: "Kaveri", description: `${long}\nRequirements\n- Excel and Tally Prime\n- Cost audits\nNice to have\n- Power BI` };

  it("sends the whole posting and keeps only what it really says", async () => {
    const ai = new StandIn([{ keywords: [{ term: "Tally Prime", must: true }, { term: "Cost audits", must: true }, { term: "Power BI", must: false }, { term: "SAP", must: true }, { term: " ", must: true }] }]);
    const { keywords, note } = await readJob(ai, job);
    expect(ai.asked[0]).toContain(job.description);
    expect(note).toBeNull();
    expect(keywords).toEqual(expect.arrayContaining([{ term: "Tally Prime", must: true }, { term: "Power BI", must: false }]));
    expect(keywords.map((item) => item.term)).not.toContain("SAP");
  });

  it("puts the requirements first when a small local model cannot hold it all", async () => {
    const ai = new StandIn([{ keywords: [] }], 2500);
    await readJob(ai, job);
    expect(ai.asked[0]!.length).toBeLessThan(job.description.length);
    expect(ai.asked[0]).toContain("Cost audits");
  });

  it("fails when the AI fails, so that a short list is never kept as if it were whole", async () => {
    await expect(readJob(new StandIn([new Error("The provider is busy.")]), job)).rejects.toThrow("The provider is busy.");
  });

  it("works without the AI when the person chooses that, and says so", () => {
    expect(readWithoutAi(job)).toMatchObject({ note: expect.stringContaining("only skills on Nana's own list"), keywords: expect.arrayContaining([{ term: "Excel", must: true }]) });
  });
});

describe("questions before tailoring", () => {
  const keywords = [{ term: "Kafka", must: false }, { term: "Lightning Web Components", must: true }, { term: "Kubernetes", must: true }, { term: "Apex", must: true }];
  const no: SkillAnswer = { key: "kubernetes", skill: "Kubernetes", has: false, detail: null };

  it("are only about skills the resume does not show, required ones first", () => {
    expect(openQuestions(ASHA, keywords, [], ["K8s"])).toEqual([
      { key: "kubernetes", skill: "Kubernetes", must: true, likely: true },
      { key: expect.any(String), skill: "Kafka", must: false, likely: false },
    ]);
  });

  it("are asked once, however the next posting writes the skill", () => {
    expect(openQuestions(ASHA, [{ term: "K8s", must: true }], [no])).toEqual([]);
  });

  it("are about every skill that is missing, and an answered one can still be looked up", () => {
    const many = ["Kafka", "Kubernetes", "Terraform", "Docker", "Redis", "GraphQL", "Snowflake", "Tableau", "Jenkins", "Ansible"].map((term) => ({ term, must: true }));
    const asked = openQuestions(MEERA, many, []);
    expect(asked).toHaveLength(many.length);
    expect(openQuestions(MEERA, many, asked.map(({ key, skill }) => ({ key, skill, has: false, detail: null })))).toEqual([]);
    expect(missingSkills(MEERA, many)).toEqual(asked);
  });

  it("find the skills a request names that the resume does not show", () => {
    const named = (request: string) => skillsInRequest(request, ASHA, keywords).map((item) => [item.skill, item.must]);
    expect(named("Stress Apex, and add K8s, Docker and Kafka")).toEqual([["Kubernetes", true], ["Kafka", false], ["Docker", false]]);
    expect(named("Make it shorter and express it in simple words")).toEqual([]);
    const facts = withAnswers(ASHA, keywords, [{ key: "docker", skill: "Docker", has: true, detail: null }], ["Docker", "Terraform"]);
    expect(facts.confirmed).toEqual([{ skill: "Docker", has: true, detail: null }]);
  });

  it("keep a skill that is being learned out of the facts", () => {
    const learning = (term: string) => withAnswers(ASHA, [{ term, must: true }], [{ key: openQuestions(MEERA, [{ term, must: true }], [])[0]!.key, skill: term, has: false, learning: true, detail: null }]);
    expect(learning("Kafka").confirmed).toEqual([{ skill: "Kafka", has: false, learning: true, detail: null }]);
    expect(factLines(learning("Kafka")).join()).not.toContain("Kafka");
    expect(learning("Apex").confirmed[0]!.learning).toBeUndefined(); // the resume shows it in use by now
  });

  it("make a yes a fact with the person's own words, and keep a no out", () => {
    const facts = withAnswers(ASHA, keywords, [no, { key: openQuestions(ASHA, keywords, [no])[0]!.key, skill: "Kafka", has: true, detail: "Sent order events through Kafka at Acme." }]);
    expect(factLines(facts)).toEqual(expect.arrayContaining(["Kafka", "Sent order events through Kafka at Acme."]));
    expect(factLines(facts)).not.toContain("Kubernetes");
    expect(facts.confirmed).toHaveLength(2); // the no is kept, so that a draft with Kubernetes is refused
  });
});
