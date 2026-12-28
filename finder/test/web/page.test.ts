// @vitest-environment happy-dom
/**
 * Smoke test of the page wiring in a simulated browser: paste a resume, check the
 * drafted profile, tick boxes, search (API mocked), and see safe, credited results.
 */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { SearchResponse } from "../../src/core/types";
import { loadFound } from "../../src/web/found";

const html = readFileSync(`${process.cwd()}/src/web/index.html`, "utf8");
const body = html.slice(html.indexOf("<body>") + 6, html.indexOf("</body>"));

const RESPONSE: SearchResponse = {
  candidates: 2,
  repeats: 1,
  sources: [{ unit: "remoteok", status: "ok", lastRunAt: 1, lastError: null, lastCount: 3 }],
  matches: [
    {
      score: 81,
      breakdown: { skills: 1, title: 1, seniority: 0.7, recency: 0.8, work: 1 },
      matchedSkills: ["Apex"],
      missingSkills: ["Java"],
      scopeReason: "Remote, open to India",
      job: {
        id: "a".repeat(32), source: "adzuna", url: "https://www.adzuna.in/x", applyUrl: "javascript:alert(1)",
        title: "<img src=x onerror=alert(1)>", company: "Acme", location: "India", workMode: "remote", workModeInferred: false,
        countries: ["IN"], remoteScope: "countries", inIndia: true, international: false, skills: ["apex", "java"],
        experienceMin: null, postedAt: Date.UTC(2026, 11, 20), excerpt: "Build things.",
        sourceCredit: { label: "Jobs by Adzuna", url: "https://www.adzuna.in" },
      },
    },
  ],
};

const calls: { url: string; body: unknown }[] = [];

beforeAll(async () => {
  document.body.innerHTML = body;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (url === "/api/config") return new Response(JSON.stringify({ turnstileSiteKey: null }));
    return new Response(JSON.stringify(RESPONSE));
  });
  await import("../../src/web/main");
});

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("page", () => {
  it("drafts a profile from pasted text", async () => {
    $<HTMLTextAreaElement>("paste").value = "Salesforce Developer\nKolkata, India\n3 years of experience with Apex, LWC and SOQL\nSkills: TypeScript";
    $("use-paste").click();
    await flush();
    expect($("profile-card").hidden).toBe(false);
    expect([$("start").hidden, $("find").hidden, $("profile-fields").hidden]).toEqual([true, false, false]); // the profile is open, to be checked
    expect($("replace").contains($("file"))).toBe(true); // the same drop box, now for another resume
    expect($<HTMLInputElement>("p-headline").value).toBe("Salesforce Developer");
    expect($<HTMLInputElement>("p-years").value).toBe("3");
    expect($<HTMLTextAreaElement>("p-skills").value).toContain("Apex");
  });

  it("sends only the edited profile and the ticked boxes", async () => {
    $<HTMLInputElement>("p-skills").value = "Apex, LWC";
    document.querySelector<HTMLInputElement>('input[name="how"][value="hybrid"]')!.checked = true;
    $("search").click();
    await flush();
    const search = calls.find((call) => call.url === "/api/search")!;
    expect(search.body).toMatchObject({ mode: "auto", where: ["india"], how: ["remote", "hybrid"], includeUnclear: false });
    expect(JSON.stringify(search.body)).not.toContain("Kolkata"); // the resume text itself is never sent
    expect((search.body as { profile: { skills: { name: string }[] } }).profile.skills.map((skill) => skill.name)).toEqual(["Apex", "LWC"]);
  });

  it("keeps the jobs it showed for Nana's list, with their scores", () => {
    expect(loadFound()!.jobs).toEqual([{ id: RESPONSE.matches[0]!.job.id, score: RESPONSE.matches[0]!.score, matched: RESPONSE.matches[0]!.matchedSkills, missing: RESPONSE.matches[0]!.missingSkills }]);
    expect($("results-card").querySelector<HTMLAnchorElement>("a[href$='nana/']")!.textContent).toBe("Approve them in Nana");
  });

  it("says in a few words what is searched, and folds the choices on a phone once there are results", () => {
    expect($("search-line").textContent).toBe("My profile · India · Remote / WFH, Hybrid");
    expect($("profile-line").textContent).toBe("Salesforce Developer, 3 years");
    expect([...$("profile-skills").children].map((item) => item.textContent)).toEqual(["Apex", "LWC"]);
    expect($("results-title").textContent).toBe("1 job fits you");
    expect($("side").className).toContain("folded");
    $("unfold").click();
    expect($("side").className).not.toContain("folded");
  });

  it("renders results as text and refuses unsafe links", () => {
    const item = $("results").querySelector("li.job")!;
    expect(item.querySelector("h3")!.textContent).toBe("<img src=x onerror=alert(1)>");
    expect(item.querySelector("img")).toBeNull();
    expect(item.querySelector("a.apply")).toBeNull(); // javascript: link dropped
    const credit = item.querySelector<HTMLAnchorElement>("a.credit.adzuna")!;
    expect(credit.textContent).toBe("Jobs by Adzuna");
    expect(credit.getAttribute("href")).toBe("https://www.adzuna.in/");
    expect($("results-card").hidden).toBe(false);
  });

  it("brings the resume, the edits and the search choices back after a refresh, until they are cleared", async () => {
    $<HTMLInputElement>("p-headline").value = "CPQ Developer";
    $<HTMLInputElement>("p-roles").value = "CPQ Developer, ";
    $("p-roles").dispatchEvent(new Event("input", { bubbles: true }));
    window.dispatchEvent(new Event("pagehide"));

    const reopen = async () => {
      document.body.innerHTML = body;
      vi.resetModules();
      await import("../../src/web/main");
    };
    await reopen();
    expect($("profile-card").hidden).toBe(false);
    expect($<HTMLInputElement>("p-headline").value).toBe("CPQ Developer");
    expect($<HTMLInputElement>("p-roles").value).toBe("CPQ Developer, "); // exactly as typed
    expect($<HTMLTextAreaElement>("p-skills").value).toBe("Apex, LWC");
    expect(document.querySelector<HTMLInputElement>('input[name="how"][value="hybrid"]')!.checked).toBe(true);
    expect($("saved-row").hidden).toBe(false);

    vi.stubGlobal("confirm", () => true);
    $("clear-saved").click();
    expect(localStorage.length).toBe(0);
    localStorage.setItem("jobfinder.saved", '{"version": 0, "resume": 5}'); // an unreadable copy is ignored
    await reopen();
    expect($("profile-card").hidden).toBe(true);
  });
});
