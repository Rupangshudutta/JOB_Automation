// @vitest-environment happy-dom
/** Reading and filling forms that Nana has no layout for, on made-up pages with what real ones have. */
import { readFileSync } from "node:fs";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FormField } from "../../src/agents/form";
import { look } from "../../src/extension/form-any";
import { FormPage } from "../../src/extension/form-dom";
import { openingOf } from "../../src/extension/sites";

const PDF = { name: "Asha_Rao_Resume.pdf", base64: btoa("%PDF-1.4 test") };
let form: FormPage;
let fields: FormField[];
const read = async (): Promise<FormField[]> => (fields = await form.read());
const named = (label: string): FormField => fields.find((field) => field.label === label)!;
const fill = async (label: string, value: string) => (await form.fill([{ index: named(label).index, value }], PDF))[0]!;
const $ = <T extends HTMLElement = HTMLInputElement>(selector: string): T => document.querySelector<T>(selector)!;

function open(name: string): void {
  const html = readFileSync(`${process.cwd()}/test/fixtures/forms/${name}.html`, "utf8");
  document.body.innerHTML = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf("<script>"));
  new Function(html.slice(html.lastIndexOf("<script>") + 8, html.lastIndexOf("</script>")))();
  form = new FormPage(null);
}

beforeAll(() => {
  vi.spyOn(Element.prototype, "getClientRects").mockImplementation(function (this: Element) {
    return (this.closest("[hidden]") ? [] : [{}]) as unknown as DOMRectList;
  });
});
beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 100 }));
afterEach(() => {
  vi.useRealTimers();
  expect(document.body.dataset.submitted).toBeUndefined();
});

describe("an employer's own page", () => {
  beforeEach(async () => {
    open("company");
    await read();
  });

  it("finds the questions, and nothing else on the page", () => {
    expect(fields.map(({ label, kind, required }) => [label, kind, required])).toEqual([
      ["First and Last Name", "text", true],
      ["Email ID", "text", true],
      ["Mobile Number", "text", false],
      ["Country", "select", true],
      ["Resume: Upload", "file", false],
      ["Are you willing to relocate?", "radio", true],
      ["Which clouds have you used?", "checkboxes", false],
      ["Earliest start date (YYYY-MM-DD)", "text", false],
      ["Why do you want to join Globex?", "textarea", true],
      ["PAN number", "text", false],
      ["I agree to the privacy policy", "checkbox", true],
    ]); // no search box, no newsletter, no trap for robots
    expect(named("Country").options).toEqual(["India", "Ireland"]);
    expect(named("Which clouds have you used?").options).toEqual(["Sales Cloud", "Service Cloud"]);
    expect(fields.filter((field) => field.has).map((field) => field.label)).toEqual(["Mobile Number"]);
  });

  it("fills every kind", async () => {
    for (const [label, value] of [["First and Last Name", "Asha Rao"], ["Country", "India"], ["Resume: Upload", "resume"], ["Are you willing to relocate?", "Yes"], ["Which clouds have you used?", "Sales Cloud"], ["Earliest start date (YYYY-MM-DD)", "2027-02-01"]] as const)
      expect(await fill(label, value)).toEqual({ label, ok: true, detail: "" });
    expect([$("#fn").value, $<HTMLSelectElement>("#country").value, $("#cv").files![0]!.name, $("#start").value]).toEqual(["Asha Rao", "1", PDF.name, "2027-02-01"]);
    expect([...document.querySelectorAll<HTMLInputElement>("input[type=radio], input[type=checkbox]")].map((box) => box.checked)).toEqual([true, false, true, false, false]);
    expect((await read()).filter((field) => !field.has).map((field) => field.label)).toEqual(["Email ID", "Why do you want to join Globex?", "PAN number", "I agree to the privacy policy"]);
  });
});

describe("a form in steps", () => {
  const next = (): void => $(".next").click();
  beforeEach(() => open("steps"));

  it("leaves a sign-in to the person", async () => {
    expect(look()).toEqual({ questions: 0, signIn: true });
    expect(await read()).toEqual([]);
  });

  it("fills each page of it, with drop-downs that are buttons", async () => {
    next();
    expect(look()).toEqual({ questions: 4, signIn: false });
    await read();
    expect(named("Country")).toMatchObject({ kind: "combobox", options: ["India", "Ireland"], required: true });
    expect($("[role=listbox]").hidden).toBe(true); // closed again
    expect(named("Email Address").has).toBe(true);
    expect(await fill("Country", "India")).toMatchObject({ ok: true });
    expect($("#country").textContent).toBe("India");
    expect(await fill("First Name", "Asha")).toMatchObject({ ok: true });

    next();
    expect((await read()).map((field) => field.label)).toEqual(["Are you legally authorized to work in India?", "Resume/CV"]);
    expect(await fill("Resume/CV", "resume")).toMatchObject({ ok: true });
    expect(await fill("Are you legally authorized to work in India?", "Maybe")).toMatchObject({ ok: false });
  });
});

it("tells one opening's form from another's", () => {
  expect(openingOf("https://job-boards.greenhouse.io/acme/jobs/12?x=1")).toBe("12");
  expect(openingOf("https://boards.greenhouse.io/embed/job_app?for=acme&token=12")).toBe("12");
  expect(openingOf("https://jobs.lever.co/acme/a-1/apply")).toBe("a-1");
  expect(openingOf("https://jobs.ashbyhq.com/acme/b-2/application")).toBe("b-2");
  expect(openingOf("https://himalayas.app/companies/acme/jobs/x")).toBeNull();
});
