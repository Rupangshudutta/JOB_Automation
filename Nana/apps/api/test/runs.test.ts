import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.js";
import { type RunPosting, startRunSchema } from "../src/runs/runs.schemas.js";
import { fillableFirst } from "../src/runs/runs.service.js";
import { siteAccess } from "../src/runs/site-access.js";

const SITE = "https://job-finder.example.dev";

function visit(method: string, headers: Record<string, string>) {
  const sent: { status: number; headers: Record<string, string>; passedOn: boolean } = { status: 200, headers: {}, passedOn: false };
  const response = {
    set statusCode(code: number) {
      sent.status = code;
    },
    setHeader: (name: string, value: string) => (sent.headers[name] = value),
    end: () => undefined,
  };
  siteAccess([SITE])({ method, headers } as unknown as IncomingMessage, response as unknown as ServerResponse, () => (sent.passedOn = true));
  return sent;
}

describe("which websites may call Nana", () => {
  it("lets the listed site in and names it in the CORS answer", () => {
    const sent = visit("GET", { host: "127.0.0.1:3000", origin: SITE });
    assert.equal(sent.passedOn, true);
    assert.equal(sent.headers["Access-Control-Allow-Origin"], SITE);
  });
  it("answers the browser's preflight itself", () => {
    const sent = visit("OPTIONS", { host: "127.0.0.1:3000", origin: SITE });
    assert.deepEqual([sent.status, sent.passedOn, sent.headers["Access-Control-Allow-Headers"]], [204, false, "Content-Type"]);
  });
  it("refuses any other site, a lookalike, and a page with no origin of its own", () => {
    for (const origin of ["https://evil.example", `${SITE}.evil.example`, "http://job-finder.example.dev", "null"]) {
      const sent = visit("POST", { host: "127.0.0.1:3000", origin });
      assert.deepEqual([sent.status, sent.passedOn, sent.headers["Access-Control-Allow-Origin"]], [403, false, undefined], origin);
    }
  });
  it("refuses a name that was pointed at this computer (DNS rebinding)", () => {
    assert.equal(visit("GET", { host: "evil.example:3000" }).status, 403);
  });
  it("still answers tools on this computer, which send no origin", () => {
    assert.equal(visit("GET", { host: "localhost:3000" }).passedOn, true);
  });
});

describe("NANA_SITE_ORIGINS", () => {
  const load = (origins: string) => loadConfig({ DATABASE_URL: "postgresql://x@127.0.0.1/x", NANA_SITE_ORIGINS: origins }).siteOrigins;
  it("reads a comma-separated list", () => assert.deepEqual(load(`${SITE}/, http://127.0.0.1:8787`), [SITE, "http://127.0.0.1:8787"]));
  it("refuses a typo instead of ignoring it", () => {
    for (const wrong of ["*", "job-finder.example.dev", `${SITE}/page`]) assert.throws(() => load(wrong), /must look like https/, wrong);
  });
});

const posting = (title: string, applyUrl: string) => ({ title, company: "Acme", url: "https://example.com/1", applyUrl });
const body = (change: object = {}) => ({
  resume: { name: "asha.pdf", text: "Asha Rao\n".repeat(20) },
  profile: {},
  jobs: [posting("Developer", "https://example.com/apply")],
  limits: { jobs: 5, tokens: 60000, minutes: 60 },
  llm: { provider: "openai", baseUrl: "http://127.0.0.1:8080/v1", model: "stub" },
  ...change,
});

describe("what the site may send", () => {
  it("accepts a small request and fills in the rest", () => {
    const parsed = startRunSchema.parse(body());
    assert.deepEqual([parsed.jobs[0]?.description, parsed.profile.skills, parsed.llm.apiKey], ["", [], ""]);
  });
  it("cuts a very long description instead of refusing the run", () => {
    const parsed = startRunSchema.parse(body({ jobs: [{ ...posting("Developer", "https://example.com/apply"), description: "x".repeat(90_000) }] }));
    assert.equal(parsed.jobs[0]?.description.length, 20_000);
  });
  it("refuses sending the key over plain http to another computer", () => {
    assert.equal(startRunSchema.safeParse(body({ llm: { provider: "openai", baseUrl: "http://192.168.1.5/v1", model: "m", apiKey: "k" } })).success, false);
  });
  it("refuses links that are not web addresses, and files that are not PDFs", () => {
    assert.equal(startRunSchema.safeParse(body({ jobs: [posting("Developer", "javascript:alert(1)")] })).success, false);
    assert.equal(startRunSchema.safeParse(body({ resume: { name: "x", text: "y".repeat(60), pdfBase64: "TVqQAAMAAAAEAAAA" } })).success, false);
  });
});

it("puts the forms Nana can fill first and keeps the match order inside each group", () => {
  const jobs = [
    posting("A", "https://remoteok.com/1"),
    posting("B", "https://jobs.lever.co/acme/1"),
    posting("C", "https://example.com/2"),
    posting("D", "https://jobs.ashbyhq.com/acme/2"),
  ] as unknown as RunPosting[];
  assert.deepEqual(fillableFirst(jobs).map((job) => job.title), ["B", "D", "A", "C"]);
});
