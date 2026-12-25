// @vitest-environment happy-dom
/** The interactive guide runs the real core modules; check its demos react to input. */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";

const html = readFileSync(`${process.cwd()}/src/web/guide.html`, "utf8");

beforeAll(async () => {
  document.body.innerHTML = html.slice(html.indexOf("<body>") + 6, html.indexOf("</body>"));
  await import("../../src/web/guide");
});

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const shown = () => document.querySelectorAll("#sim-jobs .job.on").length;

describe("guide", () => {
  it("filters sample jobs with the checkbox rule", () => {
    const indiaRemote = shown();
    expect(indiaRemote).toBeGreaterThan(0);
    $<HTMLInputElement>("w-intl").checked = true;
    $("w-intl").dispatchEvent(new Event("change"));
    expect(shown()).toBeGreaterThan(indiaRemote);
    $<HTMLInputElement>("unclear").checked = true;
    $("unclear").dispatchEvent(new Event("change"));
    expect($("sim-count").textContent).toMatch(/of 9 sample jobs shown/);
  });

  it("classifies a typed location", () => {
    $<HTMLInputElement>("loc").value = "Hybrid - Pune";
    $("loc").dispatchEvent(new Event("input"));
    expect($("loc-facts").textContent).toContain("hybrid");
    expect($("loc-facts").textContent).toContain("Hybrid in India");
  });

  it("re-scores when skills change", () => {
    const before = $("score-list").textContent;
    (document.querySelector("#skill-chips .chip") as HTMLButtonElement).click();
    expect($("score-list").textContent).not.toBe(before);
  });

  it("shows one AI setup at a time, Gemini first", () => {
    const open = () => [...document.querySelectorAll<HTMLElement>(".pane")].filter((pane) => !pane.hidden).map((pane) => pane.id);
    expect(open()).toEqual(["pane-gemini"]);
    $("tab-llama").click();
    expect(open()).toEqual(["pane-llama"]);
    expect($("cmd-llama").textContent).toContain("--port 8080 -c 8192 -np 1");
  });
});
