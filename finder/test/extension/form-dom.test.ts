// @vitest-environment happy-dom
/** Reading and filling the three kinds of form, on trimmed copies of real ones (2026-11-09). */
import { readFileSync } from "node:fs";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FormField } from "../../src/agents/form";
import type { FormSite } from "../../src/agents/form-text";
import { FormPage } from "../../src/extension/form-dom";

const PDF = { name: "Asha_Rao_Resume.pdf", base64: btoa("%PDF-1.4 test") };
let form: FormPage;
let fields: Record<string, FormField>;

async function open(site: FormSite): Promise<void> {
  const html = readFileSync(`${process.cwd()}/test/fixtures/forms/${site}.html`, "utf8");
  document.body.innerHTML = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf("<script>"));
  new Function(html.slice(html.lastIndexOf("<script>") + 8, html.lastIndexOf("</script>")))();
  form = new FormPage(site);
  fields = Object.fromEntries((await form.read()).map((field) => [field.label, field]));
}
const fill = async (label: string, value: string) => (await form.fill([{ index: fields[label]!.index, value }], PDF))[0]!;
const $ = <T extends HTMLElement = HTMLInputElement>(selector: string) => document.querySelector<T>(selector)!;

beforeAll(() => {
  // happy-dom lays nothing out: everything counts as visible unless it, or a parent, is hidden.
  vi.spyOn(Element.prototype, "getClientRects").mockImplementation(function (this: Element) {
    return (this.closest("[hidden]") ? [] : [{}]) as unknown as DOMRectList;
  });
});
beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 100 }));
afterEach(() => {
  vi.useRealTimers();
  expect(document.body.dataset.submitted).toBeUndefined(); // whatever happens, nothing is ever submitted
});

describe("Greenhouse", () => {
  beforeEach(() => open("greenhouse"));

  it("reads questions, kinds, options and what is required", () => {
    expect(fields["First Name"]).toMatchObject({ kind: "text", required: true });
    expect(fields["Phone"]).toMatchObject({ kind: "text", required: false }); // the number, not the country beside it
    expect(fields["Resume/CV"]).toMatchObject({ kind: "file", required: true });
    expect(fields["Cover Letter"]!.required).toBe(false);
    expect(fields["Will you now or in the future require sponsorship for a visa?"]).toMatchObject({ kind: "combobox", options: ["No", "Yes"], required: true });
    expect(fields["Gender"]!.options).toEqual(["Male", "Female", "Decline To Self Identify"]);
    expect([...document.querySelectorAll(".menu")].every((menu) => (menu as HTMLElement).hidden)).toBe(true); // closed again
  });

  it("fills texts, the file and drop-downs, and tells the page's own script", async () => {
    const heard = vi.fn();
    $("#first_name").addEventListener("input", heard);
    expect(await fill("First Name", "Asha")).toEqual({ label: "First Name", ok: true, detail: "" });
    expect(heard).toHaveBeenCalled();
    expect($("#first_name").value).toBe("Asha");
    expect(await fill("Resume/CV", "resume")).toMatchObject({ ok: true });
    expect($("#resume").files![0]).toMatchObject({ name: PDF.name, type: "application/pdf" });
    expect(await fill("What is your current country of residence?", "India")).toMatchObject({ ok: true });
    expect($("#question_3").parentElement!.querySelector(".select__value")!.textContent).toBe("India");
  });

  it("says so when a drop-down does not offer the answer, and chooses nothing", async () => {
    expect(await fill("What is your current country of residence?", "Iceland")).toMatchObject({ ok: false, detail: 'The page does not offer "Iceland".' });
    expect($("#question_3").parentElement!.querySelector(".select__value")!.textContent).toBe("");
  });

  it("fills again when a slow script on the page wrote over a text", async () => {
    $("#resume").addEventListener("change", () => setTimeout(() => ($("#first_name").value = "ASHA RAO (from file)"), 1700));
    const results = await form.fill([{ index: fields["First Name"]!.index, value: "Asha" }, { index: fields["Resume/CV"]!.index, value: "resume" }], PDF);
    expect(results.every((result) => result.ok)).toBe(true);
    expect($("#first_name").value).toBe("Asha");
  });

  it("finds a question that an answer brought up", async () => {
    document.querySelector("form")!.insertAdjacentHTML("beforeend", '<div class="field-wrapper"><label for="new">Which visa do you hold?</label><input id="new" type="text" required></div>');
    expect((await form.read()).map((field) => field.label)).toContain("Which visa do you hold?");
  });
});

describe("Lever", () => {
  beforeEach(() => open("lever"));

  it("handles ticks, choices, a city search and a list, and leaves consent alone", async () => {
    expect(fields["Current location"]).toMatchObject({ kind: "autocomplete", required: true });
    expect(fields["Language Skill(s) (Check all that apply)"]).toMatchObject({ kind: "checkboxes", options: ["English (ENG)", "Hindi (HIN)", "Bengali (BEN)"] });
    expect(fields["I agree to receive updates about future jobs"]!.kind).toBe("checkbox");
    expect(await fill("Language Skill(s) (Check all that apply)", "English (ENG)\nBengali (BEN)")).toMatchObject({ ok: true });
    expect(await fill("What is your notice period?", "30 days")).toMatchObject({ ok: true });
    expect(await fill("Current location", "Kolkata, India")).toMatchObject({ ok: true });
    expect(await fill("Gender", "Decline to self-identify")).toMatchObject({ ok: true });
    expect($("#location-input").value).toBe("Kolkata, West Bengal, India");
    expect([...document.querySelectorAll<HTMLInputElement>("input[type=checkbox]")].map((box) => box.checked)).toEqual([true, false, true, false]);
    expect(await fill("I agree to receive updates about future jobs", "yes")).toMatchObject({ ok: false });
  });
});

describe("Ashby", () => {
  beforeEach(() => open("ashby"));

  it("handles yes and no buttons, files and required marks", async () => {
    expect(fields["Phone"]).toMatchObject({ kind: "text", required: false }); // agreeing to text messages is not the question
    const question = "Do you have at least 1 year of Salesforce experience?";
    expect(fields[question]).toMatchObject({ kind: "yesno", options: ["Yes", "No"], required: true });
    expect(fields["Anything else you want us to know?"]!.required).toBe(false);
    expect(await fill(question, "Yes")).toMatchObject({ ok: true });
    expect(await fill("Resume", "resume")).toMatchObject({ ok: true });
    expect($("[data-option=yes]").getAttribute("aria-pressed")).toBe("true");
  });
});
