/** What Nana may put in an application form on its own, what it asks first, and what the AI may suggest. */
import type { ZodType } from "zod";
import { describe, expect, it } from "vitest";
import type { Ai } from "../../src/agents/ai";
import { cleanLabel } from "../../src/agents/form-text";
import { companyKey, decide, detectForm, isForCompany, isSensitive, matchChoice, profileKey, profileValues, questionKey, similarAnswer, type FieldKind, type FormField, type Known, type SavedAnswer } from "../../src/agents/form";
import { suggestAnswers, type Ask } from "../../src/agents/form-answers";
import { ASHA } from "./people";

const NOW = Date.UTC(2026, 11, 26);
const DAY = 86_400_000;
const PROFILE = profileValues({
  contact: { name: "Asha Rao", location: "Kolkata, India", phone: "+91 98765 43210", email: "asha@example.com", links: ["linkedin.com/in/asha", "https://github.com/asha", "https://asha.dev/linkedin.com"] },
  entries: [{ ...ASHA.entries[0]!, organization: "Acme India", dates: "Sept 2025 - Present" }],
});
const field = (label: string, kind: FieldKind = "text", more: Partial<FormField> = {}): FormField => ({ index: 0, label, kind, required: true, options: [], ...more });
const saved = (question: string, answer: string, more: Partial<SavedAnswer> = {}): SavedAnswer => ({ key: questionKey(question), company: "", question, answer, updatedAt: NOW - DAY, ...more });
const decideWith = (item: FormField, more: Partial<Known> = {}) => decide(item, { profile: PROFILE, saved: [], company: "GitLab", confirmed: new Map(), now: NOW, ...more });
const YES_NO = { options: ["Yes", "No"] };

describe("the form's address", () => {
  it.each([
    ["https://job-boards.greenhouse.io/gitlab/jobs/8638232002", "greenhouse", "https://job-boards.greenhouse.io/gitlab/jobs/8638232002"],
    ["https://jobs.lever.co/palantir/6ed76ce8", "lever", "https://jobs.lever.co/palantir/6ed76ce8/apply"],
    ["https://jobs.eu.lever.co/acme/6ed76ce8/apply?x=1", "lever", "https://jobs.eu.lever.co/acme/6ed76ce8/apply"],
    ["https://jobs.ashbyhq.com/ramp/34413f8d", "ashby", "https://jobs.ashbyhq.com/ramp/34413f8d/application"],
  ])("finds the form of %s", (address, site, url) => expect(detectForm(address)).toEqual({ site, url }));

  it.each(["https://himalayas.app/companies/egnyte/jobs/admin", "https://job-boards.greenhouse.io/gitlab", "javascript:alert(1)", "http://jobs.lever.co/a/b", "https://evilgreenhouse.io/a/jobs/1", "not an address"])(
    "leaves %s alone", (address) => expect(detectForm(address)).toBeNull(),
  );
});

describe("questions", () => {
  it("are the same whatever the case, spaces and marks", () => {
    expect(cleanLabel("Notice period?*")).toBe("Notice period?");
    expect(questionKey("Notice  period? ✱")).toBe(questionKey("notice period"));
    expect(questionKey("Notice period?")).not.toBe(questionKey("Are you serving notice?"));
    expect(questionKey("आपका नाम क्या है?")).not.toBe(""); // not only English
  });

  it.each([
    ["First Name*", "first_name"], ["Last Name", "last_name"], ["Legal Name", "full_name"], ["First and Last Name", "full_name"], ["Email ID", "email"], ["Mobile Phone Number", "phone"], ["Full name ✱", "full_name"], ["Email", "email"], ["Phone", "phone"],
    ["LinkedIn Profile", "linkedin"], ["GitHub URL", "github"], ["Current location", "location"], ["Current company", "current_company"], ["Where are you based?", "location"],
    ["What is your current country of residence?", "country"], ["Please choose the country in which you are located.", "country"],
    ["What's the name you'd prefer us to use throughout the interview process?", null], ["Why do you want to work at GitLab?", null],
  ])("%s asks for %s", (label, key) => expect(profileKey(label)).toBe(key));

  it("knows which are personal and which are about one employer", () => {
    for (const label of ["Notice period", "Expected CTC", "Do you require visa sponsorship?", "Gender", "Date of birth"]) expect(isSensitive(label)).toBe(true);
    expect(isSensitive("LinkedIn Profile")).toBe(false);
    expect(isForCompany("Have you previously worked at or consulted for GitLab?", "GitLab")).toBe(true);
    expect(isForCompany("Why do you want to work here?", "Acme")).toBe(true);
    expect(isForCompany("How did you hear about this role?", "")).toBe(false);
  });
});

describe("what the resume answers", () => {
  it("reads each detail from the right place", () => {
    expect(PROFILE).toEqual({
      full_name: "Asha Rao", first_name: "Asha", last_name: "Rao", email: "asha@example.com", phone: "+91 98765 43210", location: "Kolkata, India", country: "India",
      linkedin: "linkedin.com/in/asha", github: "https://github.com/asha", website: "https://asha.dev/linkedin.com", current_company: "Acme India", current_title: "Salesforce Developer",
    });
  });

  it("fills contact details", () => expect(decideWith(field("Email*"))).toMatchObject({ action: "fill", value: "asha@example.com" }));

  it("picks only what the form offers", () => {
    expect(decideWith(field("What is your current country of residence?", "combobox", { options: ["Indonesia", "India"] })).value).toBe("India");
    expect(decideWith(field("Country", "select", { options: ["United States", "Canada"] }))).toMatchObject({ action: "ask", reason: expect.stringContaining('"India" from your resume is not one') });
    expect(matchChoice(field("Notice", "radio", { options: ["15 days", "30 Days"] }), "30 days")).toBe("30 Days");
    expect(matchChoice(field("Notice", "radio", { options: ["15 days", "30 days"] }), "30")).toBeNull();
    expect(matchChoice(field("Languages", "checkboxes", { options: ["English", "Hindi"] }), "Hindi\nFrench")).toBeNull();
  });
});

describe("the decision", () => {
  it("never handles numbers that prove who someone is or open an account", () => {
    for (const label of ["PAN number", "Aadhaar card no.", "Passport number*", "Social Security Number", "Bank account number", "IFSC code"])
      expect(decideWith(field(label), { saved: [saved(label, "123")] })).toMatchObject({ action: "leave", value: null });
    expect(decideWith(field("Do you hold a valid passport?", "radio", YES_NO)).action).toBe("ask");
  });

  it("attaches the resume, and leaves other files and every tick box to the person", () => {
    expect(decideWith(field("Resume/CV", "file"))).toMatchObject({ action: "fill", value: "resume" });
    expect(decideWith(field("Cover Letter", "file", { required: false })).action).toBe("blank");
    expect(decideWith(field("Writing sample", "file")).action).toBe("leave");
    expect(decideWith(field("I agree to the privacy policy", "checkbox")).action).toBe("leave");
  });

  it("asks a new question only when the form requires it", () => {
    expect(decideWith(field("How did you hear about us?")).action).toBe("ask");
    expect(decideWith(field("How did you hear about us?", "text", { required: false })).action).toBe("blank");
    expect(decideWith(field("Gender", "combobox", { required: false, options: ["Male", "Female", "Decline To Self Identify"] })).action).toBe("blank"); // never chosen for them
  });

  it("uses a saved answer, but checks personal and old ones first", () => {
    const question = "Are you subject to a non-compete?";
    expect(decideWith(field(question, "yesno", YES_NO), { saved: [saved(question, "no")] })).toMatchObject({ action: "fill", value: "No" });
    expect(decideWith(field("Expected salary (INR)"), { saved: [saved("Expected salary (INR)", "12 LPA")] })).toMatchObject({ action: "ask", suggestion: "12 LPA" });
    const employed = "Are you currently employed?";
    expect(decideWith(field(employed, "yesno", YES_NO), { saved: [saved(employed, "Yes")] }).action).toBe("fill");
    expect(decideWith(field(employed, "yesno", YES_NO), { saved: [saved(employed, "Yes", { updatedAt: NOW - 31 * DAY })] })).toMatchObject({ action: "ask", suggestion: "Yes" });
  });

  it("uses the answer for this job, personal or not", () => {
    const confirmed = new Map([[questionKey("Expected salary (INR)"), "14 LPA"]]);
    expect(decideWith(field("Expected salary (INR)"), { confirmed, saved: [saved("Expected salary (INR)", "12 LPA")] })).toMatchObject({ action: "fill", value: "14 LPA" });
  });

  it("never gives one employer an answer that was written for another", () => {
    const why = "Why do you want to join us?";
    const all = [saved(why, "I read GitLab's handbook.", { company: companyKey("GitLab") })];
    expect(decideWith(field(why), { saved: all }).action).toBe("fill");
    expect(decideWith(field(why), { saved: all, company: "Ramp" }).action).toBe("ask");
    expect(similarAnswer("Why do you want to join us now?", all)).toBeNull();
  });
});

describe("suggested answers", () => {
  const JOB = { title: "Salesforce Developer", company: "Globex", description: "We need Apex, LWC and Kafka." };
  const ask = (item: FormField): Ask => ({ field: item, decision: { action: "ask", value: null, reason: "A new question.", suggestion: null } });
  class StandIn implements Ai {
    readonly local = false;
    readonly asked: string[] = [];
    constructor(private readonly rounds: (string | null)[][]) {}
    contextTokens = async () => null;
    async completeJson<T>(_system: string, user: string, schema: ZodType<T>): Promise<T> {
      const answers = this.rounds[this.asked.push(user) - 1];
      if (!answers) throw new Error("The model is gone.");
      return schema.parse({ answers: answers.map((answer, n) => ({ number: n + 1, answer })) });
    }
  }
  const WHY = field("Why do you want to work here?", "textarea");
  const GOOD = "I built a quote approval workflow in Apex and LWC, and this role needs both.";

  it("sends an answer that invents something back with the reason, and keeps the next good one", async () => {
    const ai = new StandIn([["I ran Kafka for years."], [GOOD]]);
    const [first] = await suggestAnswers(ai, [ask(WHY)], JOB, ASHA, []);
    expect(first!.decision).toMatchObject({ action: "ask", suggestion: GOOD, reason: expect.stringContaining("Please check it") });
    expect(ai.asked[1]).toContain("Your last answer was not usable: the answer mentions Kafka");
  });

  it("gives up after three rounds, and the person answers", async () => {
    const ai = new StandIn([["Kafka."], ["Kafka!"], ["Kafka?"], ["Kafka..."]]);
    expect((await suggestAnswers(ai, [ask(WHY)], JOB, ASHA, []))[0]!.decision.suggestion).toBeNull();
    expect(ai.asked).toHaveLength(3);
  });

  it("never sends personal questions, or ones only the person can answer", async () => {
    const ai = new StandIn([[null]]);
    await suggestAnswers(ai, [ask(field("Expected salary?")), ask(field("Have you ever applied to Globex before?")), ask(WHY)], JOB, ASHA, []);
    expect(ai.asked[0]).toContain("1. Why do you want to work here?");
    expect(ai.asked[0]).not.toMatch(/salary|before/);
    expect(ai.asked[0]).not.toContain(ASHA.contact.email);
    expect(ai.asked).toHaveLength(1); // null is an answer: it is not asked again
  });

  it("takes an option exactly as the form has it, and refuses links and placeholders", async () => {
    const experience = field("Do you know Apex?", "yesno", YES_NO);
    const [choice, text] = await suggestAnswers(new StandIn([["yes", "See https://example.com"], [null]]), [ask(experience), ask(WHY)], JOB, ASHA, []);
    expect(choice!.decision.suggestion).toBe("Yes");
    expect(text!.decision.suggestion).toBeNull();
  });

  it("offers an earlier answer to nearly the same question without asking the AI", async () => {
    const ai = new StandIn([]);
    const earlier = [saved("How many years of Salesforce development experience do you have?", "1 year")];
    const [result] = await suggestAnswers(ai, [ask(field("How many years of Salesforce development experience have you?"))], JOB, ASHA, earlier);
    expect(result!.decision).toMatchObject({ suggestion: "1 year", reason: expect.stringContaining("like this before") });
    expect(ai.asked).toEqual([]);
  });

  it("works without an AI, and says when the AI fails at once", async () => {
    expect((await suggestAnswers(null, [ask(WHY)], JOB, ASHA, []))[0]!.decision.suggestion).toBeNull();
    await expect(suggestAnswers(new StandIn([]), [ask(WHY)], JOB, ASHA, [])).rejects.toThrow("The model is gone.");
  });
});
