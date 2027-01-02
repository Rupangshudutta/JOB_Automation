/** Who to write to, what to write, and the file it goes into. */
import { describe, expect, it } from "vitest";
import type { Ai } from "../../src/agents/ai";
import { contactsInPosting, isOwnDomain } from "../../src/agents/contact";
import { emailProblems, emailSubject, wholeEmail, writeEmail } from "../../src/agents/email";
import { emailFile } from "../../src/web/email-file";
import { FindContactSchema, findAtHunter } from "../../src/worker/nana/hunter";
import { ASHA, MEERA, TODAY } from "./people";

// The same cases as the Python tests, most of them from real postings.
describe("an address in the posting", () => {
  it.each([
    ["Send your CV to jobs@acme.com.", ["jobs@acme.com"]],
    ["Please email your resume to hr [at] acme [dot] com today.", ["hr@acme.com"]],
    ["Questions about your data? Write to privacy@acme.com.", []],
    ["For accommodations, contact access@acme.com.", []],
    ["Apply by writing to noreply@acme.com.", []],
    ["Our office address is info@acme.com.", []],
    ["We move through the backlog quickly; contact team@acme.com.", []], // "through" is not "hr"
    ["Send your CV to jobs@acme.com. Recruiters: jobs@acme.com.", ["jobs@acme.com"]],
    ["We are hiring engineers who love Apex.", []],
    ["Send your resume to [jobs@acme.com](mailto:jobs@acme.com).", ["jobs@acme.com"]],
    ["If you require accommodations during the hiring process, please contact [people@hippocraticai.com](mailto:people@hippocraticai.com).", []],
    ["To discuss any adjustments to the application process or provide us with feedback please contact hr@curtins.com", []],
    ["Job offers only originate from an @mavenclinic.com email address (e.g jsmith@mavenclinic.com).", []],
    ["Email your portfolio, GitHub repository, and 1-2 projects to [techjobs@fluencetraining.com](mailto:techjobs@fluencetraining.com), along with a short note on a security/privacy consideration you implemented.", ["techjobs@fluencetraining.com"]],
    ["If you would like to request an alternative selection process, please contact us at [careers@duckduckgo.com](mailto:careers@duckduckgo.com).", []],
    ["For general and additional inquiries, please contact us at careers@mavenclinic.com.", []],
    ["If you have any questions or comments, please send an email to privacy@jumio.com.", []],
  ])("%s", (text, expected) => expect(contactsInPosting(text, "Acme").map((contact) => contact.email)).toEqual(expected));

  // How Indian postings say it, and words for a job that are also words for another purpose.
  it.each([
    ["Share your updated profile at hr@acme.com", ["hr@acme.com"]],
    ["Interested candidates can write to priya.sen@acme.com", ["priya.sen@acme.com"]],
    ["If interested, please reach out to priya.sen@acme.com.", ["priya.sen@acme.com"]],
    ["Kindly forward your bio-data to jobs@acme.com", ["jobs@acme.com"]],
    ["Profiles can be shared with priya.sen@acme.com", ["priya.sen@acme.com"]],
    ["Mention your current CTC, expected CTC and notice period, and write to priya.sen@acme.com", ["priya.sen@acme.com"]],
    ["Please e-mail your r\u00e9sum\u00e9 to jobs@acme.com", ["jobs@acme.com"]],
    ["To apply for Application Support, mail your CV to hr@acme.com", ["hr@acme.com"]],
    ["Send your CV for Customer Support Executive to hr@acme.com", ["hr@acme.com"]],
    ["Walk in, or send your CV for Medical Coder or Fraud Analyst to hr@acme.com", ["hr@acme.com"]],
    ["Interested candidates can share their resume at:\nhr@acme.com", ["hr@acme.com"]],
    ["How to apply\n\nEmail ID: hr@acme.com\nRegards", ["hr@acme.com"]],
    ["Follow us online.\nteam@acme.com", []],
    ["To delete your candidate profile, mail team@acme.com", []],
    ["If you need support during the application process, contact team@acme.com", []],
    ["For support, contact the hiring desk at team@acme.com", []],
    ["If you are interested in our products, write to team@acme.com", []],
    ["For medical reasons you can apply later. Write to team@acme.com", []],
  ])("%s", (text, expected) => expect(contactsInPosting(text, "Acme").map((contact) => contact.email)).toEqual(expected));

  it.each([
    ["Send your CV to info@acme.com", ["info@acme.com"]],
    ["To apply, write to info@acme.com", ["info@acme.com"]],
    ["Resumes can be mailed to info@acme.com", ["info@acme.com"]],
    ["Share your profile at info@acme.com or hr@acme.com", ["hr@acme.com", "info@acme.com"]], // the hiring address first
    ["For questions about your application, mail info@acme.com", []],
    ["Our HR team is at info@acme.com", []],
    ["Interested candidates can call us or visit our office. Info: info@acme.com", []],
    ["Send your CV to privacy@acme.com", []],
    ["Send your CV to noreply@acme.com", []],
  ])("a general mailbox only when the posting says to apply there: %s", (text, expected) =>
    expect(contactsInPosting(text, "Acme").map((contact) => contact.email)).toEqual(expected));

  it("keeps its sentence, and comes first when it is the company's own", () => {
    const found = contactsInPosting("We value you.\nSend your CV to acme.hiring@gmail.com. Or send it to jobs@acme.com. For accommodations, contact access@acme.com.", "Acme");
    expect(found.map(({ email, evidence, ownDomain }) => [email, evidence, ownDomain])).toEqual([
      ["jobs@acme.com", "Or send it to jobs@acme.com", true],
      ["acme.hiring@gmail.com", "Send your CV to acme.hiring@gmail.com", false],
    ]);
  });

  it.each([
    ["jobs@mitremedia.com", "Mitre Media", true], ["techjobs@fluencetraining.com", "Fluence International, Inc.", true], ["careers@marktine.com", "Marktine Technology Solutions Pvt Ltd", true],
    ["hiring.acme@gmail.com", "Acme", false], ["jobs@other-company.com", "Acme", false],
  ])("%s belongs to %s: %s", (email, company, own) => expect(isOwnDomain(email, company)).toBe(own));
});

describe("an address from Hunter.io", () => {
  const person = (value: string, more: object = {}) => ({
    value, first_name: "Priya", last_name: "Sen", position: "Recruiter", confidence: 90, provenance: "found", sources: [{ uri: "https://acme.com/careers" }], verification: { status: "valid" }, ...more,
  });
  async function ask(answer: unknown, status = 200) {
    const seen: { url: string; key: string | null }[] = [];
    const contact = await findAtHunter({ company: "Acme Pvt Ltd", key: "made-up-key" }, (async (input: string, init: RequestInit) => {
      seen.push({ url: input, key: new Headers(init.headers).get("X-API-KEY") });
      return new Response(JSON.stringify(answer), { status });
    }) as typeof fetch);
    return { contact, seen };
  }

  it("is the best hiring contact, with where it was published", async () => {
    const { contact, seen } = await ask({ data: { emails: [person("payroll@acme.com", { position: "Payroll", confidence: 99 }), person("priya@acme.com", { position: "Talent Acquisition Lead", confidence: 80 }), person("x@other.io", { confidence: 99 })] } });
    expect(contact).toEqual({ email: "priya@acme.com", name: "Priya Sen", evidence: "Hunter.io, Talent Acquisition Lead, published at https://acme.com/careers", ownDomain: true });
    // Nothing about the person, and the key is not in the address.
    expect(seen).toEqual([{ url: "https://api.hunter.io/v2/domain-search?company=Acme+Pvt+Ltd&department=hr&limit=10", key: "made-up-key" }]);
  });

  it("is never a guessed, invalid or non-hiring one", async () => {
    const emails = [person("guess@acme.com", { provenance: "inferred" }), person("old@acme.com", { verification: { status: "invalid" } }), person("privacy@acme.com"), person("not an address"), person("bare@acme.com", { first_name: null, last_name: null, position: null, sources: null, verification: null, confidence: null, provenance: "inferred" })];
    expect((await ask({ data: { emails } })).contact).toBeNull();
  });

  it.each([[401, "refused the key"], [429, "no searches left"], [500, "error 500"]])("says what went wrong on %s, without the key", async (status, says) => {
    const error = await ask({}, status).catch((reason: Error) => reason);
    expect((error as Error).message).toContain(says);
    expect((error as Error).message).not.toContain("made-up-key");
  });

  it("says so when the answer is something else, and takes only a key that can be one", async () => {
    await expect(ask({ hello: 1 })).rejects.toThrow("could not read");
    expect(FindContactSchema.safeParse({ company: "Acme", key: "a b\nX-Other: 1 and more" }).success).toBe(false);
  });
});

const JOB = { title: "Salesforce CPQ Developer", company: "Globex", description: "You will build quote approvals in Apex and LWC. Kafka is a plus.\nRequirements\n- Apex\n- LWC" };
const KEYWORDS = [{ term: "Apex", must: true }, { term: "LWC", must: true }, { term: "Kafka", must: false }];
const GOOD = "At Acme I built the quote approval workflow in Apex and LWC, close to the quote approvals in your posting.\n\nI also cut PDF generation from about 12 s to 1 s.";

class StandIn implements Ai {
  readonly local = true;
  asked: string[] = [];
  constructor(private readonly drafts: string[]) {}
  contextTokens = async () => 8192;
  async completeJson<T>(system: string, user: string, schema: { parse(value: unknown): T }): Promise<T> {
    this.asked.push(`${system}\n${user}`);
    const body = this.drafts.shift();
    if (body === undefined) throw new Error("The model is gone.");
    return schema.parse({ body });
  }
}

describe("the email", () => {
  it("is written from work that fits the posting, and the AI never sees contact details", async () => {
    const ai = new StandIn([`Hi Priya,\n\n${GOOD}\n\nBest regards,\nAsha`]);
    expect(await writeEmail(ai, JOB, KEYWORDS, ASHA, TODAY)).toEqual({ body: GOOD, byAi: true });
    expect(ai.asked[0]).toContain("j1g1b1".slice(0, 2) + ": Built the quote approval workflow in Apex and LWC.");
    expect(ai.asked[0]).not.toMatch(/Asha Rao|asha@example|98765/);
  });

  it("goes back when it claims too much, and then passes", async () => {
    const ai = new StandIn([`${GOOD} I also ran Kafka for 9 years.`, GOOD]);
    expect(await writeEmail(ai, JOB, KEYWORDS, ASHA, TODAY)).toEqual({ body: GOOD, byAi: true });
    expect(ai.asked[1]).toContain("it mentions Kafka, which is not in your resume");
    expect(ai.asked[1]).toContain("claims 9 years");
  });

  it.each([
    ["I am excited to join and I use Apex and LWC.", "fits every company"],
    ["I know many things and learn quickly.", "0 of the things this job asks for; use Apex, LWC"],
    ["I use Apex and LWC. See https://asha.dev", "a link or an address"],
    ["I use Apex and LWC at [company].", "placeholder"],
    ["I use Apex and LWC. ".repeat(50), "the most is 170"],
  ])("refuses: %.40s", (body, reason) => expect(emailProblems(body, JOB, KEYWORDS, ASHA, TODAY).join("; ")).toContain(reason));

  it("falls back to resume lines after three bad drafts, or without an AI", async () => {
    const ai = new StandIn(["Kafka.", "Kafka!", "Kafka?", GOOD]);
    const plain = await writeEmail(ai, JOB, KEYWORDS, ASHA, TODAY);
    expect(ai.asked).toHaveLength(3);
    expect(plain.byAi).toBe(false);
    expect(plain.body).toMatch(/^Work of mine that fits this role:\n- Acme: Built the quote approval workflow in Apex and LWC\./);
    expect(await writeEmail(null, JOB, KEYWORDS, ASHA, TODAY)).toEqual(plain);
    expect((await writeEmail(null, { ...JOB, title: "Accountant" }, [{ term: "GST returns", must: true }], MEERA, TODAY)).body).toContain("- Kaveri Mills: Filed GST returns");
  });

  it("says when the AI fails at once", () => expect(writeEmail(new StandIn([]), JOB, KEYWORDS, ASHA, TODAY)).rejects.toThrow("The model is gone."));

  it("gets its greeting, subject, posting and signature from code", () => {
    expect(emailSubject(JOB, ASHA)).toBe("Application for Salesforce CPQ Developer: Asha Rao");
    expect(wholeEmail(GOOD, { ...JOB, url: "https://globex.test/1" }, { name: "Priya Sen" }, ASHA)).toBe(
      `Hi Priya,\n\nI'm applying for the Salesforce CPQ Developer role at Globex. My resume for it is attached.\n\n${GOOD}\n\nThe posting: https://globex.test/1\n\nThank you for your time.\n\nBest regards,\nAsha Rao\n+91 98765 43210 | asha@example.com`,
    );
    expect(wholeEmail(GOOD, { ...JOB, url: "" }, { name: null }, ASHA)).toMatch(/^Hello,\n/);
  });
});

describe("the email file", () => {
  const mail = { to: "jobs@acme.com\r\nBcc: everyone@acme.com", subject: "Application for Développeur: आशा", body: "Hello,\nनमस्ते ₹5", file: { name: 'Asha "CV"\r\n.pdf', bytes: new Uint8Array(20_000).fill(65) } };
  const file = emailFile(mail, { unsent: true });
  const part = (n: number): string => file.split(/^--nana-[\w-]+/m)[n]!;
  const decode = (text: string): string => Buffer.from(text, "base64").toString("utf8");

  it("holds the text and the PDF, and opens as a message that is not sent yet", () => {
    expect(file).toMatch(/^X-Unsent: 1\r\n/);
    expect(decode(part(1).split("\r\n\r\n")[1]!)).toBe("Hello,\r\nनमस्ते ₹5");
    expect(decode(part(2).split("\r\n\r\n")[1]!).slice(0, 20_000)).toBe("A".repeat(20_000));
    expect(Math.max(...file.split("\r\n").map((line) => line.length))).toBeLessThanOrEqual(998);
    expect(emailFile(mail)).not.toContain("X-Unsent");
  });

  it("lets nothing add a header line", () => {
    const [head] = file.split("\r\n\r\n");
    expect(head).toContain("To: jobs@acme.com Bcc: everyone@acme.com\r\nSubject: =?UTF-8?B?");
    expect(head).not.toMatch(/^Bcc:/m);
    const subject = [...head!.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)].map(([, word]) => decode(word!)).join("");
    expect(subject).toBe("Application for Développeur: आशा");
    expect(file).toContain('filename="Asha _CV_ .pdf"');
  });
});
