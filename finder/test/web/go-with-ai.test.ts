// @vitest-environment happy-dom
/** Go with AI: what it checks before it opens Nana, and what it leaves for Nana to read. */
import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadRun } from "../../src/web/run-limit";
import { loadSaved } from "../../src/web/saved";

const html = readFileSync(`${process.cwd()}/src/web/index.html`, "utf8");
const RESUME = "Asha Rao\nSalesforce Developer\nasha@example.com\nKolkata, India\n3 years of experience with Apex, LWC and SOQL";
const AI = { mode: "cloud", baseUrl: "https://api.anthropic.com", model: "claude-opus-5-6", apiKey: "made-up-key", remember: true };

let config: () => Response;
let calls: { url: string; body: string }[] = [];
const opened = vi.fn();
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const flush = () => new Promise((resolve) => setTimeout(resolve, 30));
const press = async () => {
  $("go-ai").click();
  await flush();
};
const status = () => $("search-status").textContent!;

beforeAll(async () => {
  document.body.innerHTML = html.slice(html.indexOf("<body>") + 6, html.indexOf("</body>"));
  localStorage.setItem("jobfinder.llm", JSON.stringify(AI));
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    calls.push({ url, body: String(init.body ?? "") });
    return url === "/api/nana/config" ? config() : new Response(JSON.stringify({ turnstileSiteKey: null }));
  });
  vi.spyOn(location, "assign").mockImplementation(opened);
  await import("../../src/web/main");
  $<HTMLTextAreaElement>("paste").value = RESUME;
  $("use-paste").click();
  await flush();
});

beforeEach(() => {
  calls = [];
  opened.mockClear();
  config = () => new Response(JSON.stringify({ open: true }));
  $<HTMLInputElement>("run-tokens").value = "150000";
});

describe("Go with AI", () => {
  it("sits next to Find jobs, and nothing on the page asks for start-nana.bat any more", () => {
    expect($("go-ai").previousElementSibling!.id).toBe("search");
    expect(html).not.toMatch(/start-nana|127\.0\.0\.1:3000/);
  });

  it("saves the resume, the profile and the limit in this browser, then opens Nana", async () => {
    $<HTMLInputElement>("p-roles").value = "Salesforce Developer"; // typed, with no change event yet
    $<HTMLInputElement>("run-tokens").value = "80000";
    await press();
    expect(opened).toHaveBeenCalledExactlyOnceWith("/nana/?find");
    expect(loadSaved()).toMatchObject({ resume: { text: RESUME }, fields: { roles: "Salesforce Developer" } });
    expect(loadRun()).toEqual({ limit: 80_000, spent: 0 });
  });

  it("starts a new count of tokens each time", async () => {
    localStorage.setItem("jobfinder.run", JSON.stringify({ limit: 150_000, spent: 149_000 }));
    await press();
    expect(loadRun().spent).toBe(0);
  });

  it("sends neither the resume nor the key to this site's server", async () => {
    await press();
    expect(calls.map((call) => call.url)).toEqual(["/api/nana/config"]);
    expect(calls[0]!.body).toBe("");
  });

  it.each([
    ["Nana is closed", () => new Response(JSON.stringify({ open: false })), "Nana is not open yet"],
    ["the site does not answer", () => { throw new TypeError("Failed to fetch"); }, "Nana did not answer"],
    ["the site fails", () => new Response("oops", { status: 500 }), "Nana did not answer"],
  ])("stays on the page and says why when %s", async (_when, answer, reason) => {
    config = answer;
    await press();
    expect(status()).toContain(reason);
    expect(opened).not.toHaveBeenCalled();
    expect($<HTMLButtonElement>("go-ai").disabled).toBe(false);
  });

  it("does not open Nana with a limit that is not one, or with half a search", async () => {
    $<HTMLInputElement>("run-tokens").value = "5";
    await press();
    expect(status()).toContain("between 10,000 and 5,000,000");
    $<HTMLInputElement>("run-tokens").value = "150000";
    document.querySelector<HTMLInputElement>('input[name="mode"][value="role"]')!.checked = true;
    await press();
    expect(status()).toContain("Type a role or headline");
    document.querySelector<HTMLInputElement>('input[name="mode"][value="auto"]')!.checked = true;
    expect(opened).not.toHaveBeenCalled();
  });

  it("says so when the browser does not let the page save anything", async () => {
    const refuse = vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    await press();
    refuse.mockRestore();
    expect(status()).toContain("does not let the page save your profile");
    expect(opened).not.toHaveBeenCalled();
  });
});
