/**
 * Reads and fills application forms on the page itself: Greenhouse, Lever and Ashby by their own layout, and any other
 * by what all forms have (form-any.ts).
 *
 * The page is read the way a person reads it: one question for each block, its label, its control and the control's
 * own options. The layouts come from real forms checked on 2026-11-09. Nothing here presses a submit button.
 */
import type { FieldKind, FormField } from "../agents/form";
import { cleanLabel, RESUME_VALUE, type FormSite } from "../agents/form-text";
import { findQuestions, labelOf, nothingChosen } from "./form-any";
import type { FilePart, FillResult, Value } from "./messages";

/** Where each site puts one question, and its title. */
const LAYOUTS: Record<FormSite, { block: string; title: string }> = {
  greenhouse: { block: ".field-wrapper, .eeoc__question__wrapper, fieldset.phone-input", title: "legend, label, .label" },
  lever: { block: "li.application-question", title: ".application-label" },
  ashby: { block: ".ashby-application-form-field-entry", title: ".ashby-application-form-question-title" },
};
export const blockSelector = (site: FormSite): string => LAYOUTS[site].block;

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const visible = (element: Element): boolean => element.getClientRects().length > 0;
const textOf = (element: Element | null | undefined): string => ((element as HTMLElement | null)?.innerText || element?.textContent || "").trim();

/** Waits for something to show up. Undefined when it does not. */
async function until<T>(look: () => T | undefined, ms: number): Promise<T | undefined> {
  for (const end = Date.now() + ms; ; await pause(50)) {
    const found = look();
    if (found !== undefined || Date.now() >= end) return found;
  }
}

interface Found {
  field: FormField;
  block: Element;
  control: HTMLElement;
  /** The inputs or buttons behind the options, in the same order. */
  choices: HTMLElement[];
}

function labelFor(control: Element): Element | null {
  return control.id ? document.querySelector(`label[for="${CSS.escape(control.id)}"]`) : null;
}

/** What a tick or a round button stands for. */
const choiceText = (choice: HTMLElement): string => labelOf(choice) || textOf(choice.closest("label")) || (choice as HTMLInputElement).value;
const choicesIn = (select: HTMLSelectElement): string[] =>
  [...select.options].filter((option, place) => option.value !== "" && !option.disabled && !(place === 0 && nothingChosen(option.text))).map((option) => option.text);

function findControl(block: Element): { kind: FieldKind; control: HTMLElement; choices: HTMLElement[] } | null {
  const controls = [...block.querySelectorAll<HTMLElement>("input, select, textarea, button[data-option], [role=combobox]")].filter(
    (item) => item.getAttribute("aria-hidden") !== "true" && !(item instanceof HTMLInputElement && ["hidden", "submit"].includes(item.type)),
  );
  const pick = (selector: string): HTMLElement[] => controls.filter((item) => item.matches(selector));
  const one = (kind: FieldKind, found: HTMLElement[], choices: HTMLElement[] = []) => ({ kind, control: found[0]!, choices });

  const files = pick("input[type=file]");
  if (files.length) return one("file", files);
  const areas = pick("textarea").filter(visible);
  if (areas.length) return one("textarea", areas);
  const buttons = pick("button[data-option]");
  if (buttons.length) return one("yesno", buttons, buttons);
  const texts = pick("input:not([type]), input[type=text], input[type=email], input[type=tel], input[type=url], input[type=number]").filter((item) => item.getAttribute("role") !== "combobox");
  if (texts.length) return one(texts[0]!.getAttribute("aria-autocomplete") === "list" || texts[0]!.classList.contains("location-input") ? "autocomplete" : "text", texts);
  const radios = pick("input[type=radio]");
  if (radios.length) return one("radio", radios, radios);
  const ticks = pick("input[type=checkbox]");
  if (ticks.length) return one(ticks.length > 1 ? "checkboxes" : "checkbox", ticks, ticks);
  const selects = pick("select");
  if (selects.length) return one("select", selects);
  const combos = pick("[role=combobox]");
  return combos.length ? one("combobox", combos) : null;
}

const openOptions = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>("[role=option], .dropdown-results > div")].filter(visible);

function mouse(element: Element): void {
  for (const type of ["mousedown", "mouseup", "click"]) element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, button: 0 }));
}
const key = (element: Element, name: string): boolean => element.dispatchEvent(new KeyboardEvent("keydown", { key: name, code: name, bubbles: true, cancelable: true }));

/** Opens a drop-down that is built from ordinary elements. Some open on the mouse, others on the arrow key. */
async function openMenu(control: HTMLElement): Promise<HTMLElement[]> {
  control.focus();
  mouse(control);
  let options = await until(() => (openOptions().length ? openOptions() : undefined), 400);
  if (!options) {
    key(control, "ArrowDown");
    options = await until(() => (openOptions().length ? openOptions() : undefined), 400);
  }
  return options ?? [];
}

export class FormPage {
  private found: Found[] = [];
  /** Options read once stay known: reading them means opening the menu, which should not happen again. */
  private readonly menus = new Map<string, string[]>();

  constructor(private readonly site: FormSite | null) {}

  isThere(): boolean {
    return this.site ? document.querySelector(blockSelector(this.site)) !== null : findQuestions().length > 0;
  }

  /** With `keep`, fields that have something in them are marked, so that nobody writes over them. */
  async read(keep = false): Promise<FormField[]> {
    return this.site ? this.readKnown(LAYOUTS[this.site], keep) : this.readAny();
  }

  /** The options of a drop-down that only shows them when it is open. */
  private async optionsOf(control: HTMLElement, label: string): Promise<string[]> {
    const options = this.menus.get(label) ?? (await openMenu(control)).map(textOf);
    this.menus.set(label, options);
    key(control, "Escape");
    if (await until(() => (openOptions().length ? undefined : true), 150)) return options;
    mouse(document.body); // some close only on a click beside them
    return options;
  }

  private async readAny(): Promise<FormField[]> {
    this.found = [];
    for (const { kind: found, block, control, choices, title, has } of findQuestions()) {
      const label = cleanLabel(title.replace(/\s*\(?\b(?:required|optional)\b\)?\s*$/i, "")).slice(0, 1000);
      if (!label) continue;
      let kind = found;
      let options: string[] = [];
      if (kind === "select") options = choicesIn(control as HTMLSelectElement);
      else if (choices.length) options = choices.map(choiceText);
      else if (kind === "combobox" && !has) {
        options = (await this.optionsOf(control, label)).filter((option) => !nothingChosen(option));
        if (!options.length && control instanceof HTMLInputElement) kind = "autocomplete";
      }
      const required = control.matches("[required], [aria-required=true]") || block.matches("[aria-required=true]") || /[*✱]|\(?\brequired\)?\s*$/i.test(title);
      this.add({ label, kind, required, options, has }, block, control, choices);
    }
    return this.found.map((item) => item.field);
  }

  private add(field: Omit<FormField, "index">, block: Element, control: HTMLElement, choices: HTMLElement[]): void {
    const options = [...new Set(field.options.map((option) => cleanLabel(option).slice(0, 300)))].filter(Boolean).slice(0, 400);
    this.found.push({ field: { ...field, index: this.found.length, options }, block, control, choices });
  }

  private async readKnown({ block: selector, title }: { block: string; title: string }, keep: boolean): Promise<FormField[]> {
    const all = [...document.querySelectorAll(selector)];
    const blocks = all.filter((block) => visible(block) && !all.some((other) => other !== block && block.contains(other)));
    this.found = [];
    for (const block of blocks) {
      const parts = findControl(block);
      if (!parts) continue;
      const { control, choices } = parts;
      let { kind } = parts;
      const titleElement = block.querySelector(title) ?? labelFor(control);
      const raw = textOf(titleElement) || control.getAttribute("aria-label") || control.getAttribute("placeholder") || control.getAttribute("name") || "";
      const label = cleanLabel(raw).slice(0, 1000);
      if (!label) continue;

      let options: string[] = [];
      if (kind === "select") options = choicesIn(control as HTMLSelectElement);
      else if (kind === "yesno") options = choices.map(textOf);
      else if (choices.length) options = choices.map(choiceText);
      else if (kind === "combobox") {
        options = await this.optionsOf(control, label);
        if (!options.length) kind = "autocomplete"; // options only come after typing, as in a search for a city
      }
      const required =
        block.querySelector('[required], [aria-required="true"], .required') !== null || /[*✱]\s*$/.test(raw) || /(^|[\s_-])_?required/i.test(titleElement?.getAttribute("class") ?? "");
      const typed = kind === "text" || kind === "textarea" || kind === "autocomplete";
      this.add({ label, kind, required, options, ...(keep && typed && (control as HTMLInputElement).value.trim() ? { has: true } : {}) }, block, control, choices);
    }
    return this.found.map((item) => item.field);
  }

  /** Puts the values in, and looks at each one afterwards to see whether the page kept it. */
  async fill(values: readonly Value[], resume: FilePart | null): Promise<FillResult[]> {
    const wanted = values.flatMap(({ index, value }) => (this.found[index] ? [{ ...this.found[index], value }] : []));
    // The resume goes first: some sites read it and write over the name and email.
    wanted.sort((a, b) => Number(b.field.kind === "file") - Number(a.field.kind === "file"));
    const results: FillResult[] = [];
    for (const item of wanted) {
      let problem = await this.put(item, item.value, resume);
      if (problem) {
        await pause(300); // the page may still have been busy
        problem = await this.put(item, item.value, resume);
      }
      results.push({ label: item.field.label, ok: !problem, detail: problem ?? "" });
      if (item.field.kind === "file" && !problem) await pause(1500);
    }
    // A last look: a slow script may have emptied or changed a text since.
    await pause(300);
    for (const [index, item] of wanted.entries()) {
      if ((item.field.kind !== "text" && item.field.kind !== "textarea") || !results[index]!.ok || (item.control as HTMLInputElement).value === item.value) continue;
      const problem = await this.put(item, item.value, resume);
      results[index] = { label: item.field.label, ok: !problem, detail: problem ?? "" };
    }
    return results;
  }

  /** Returns what went wrong, or null. */
  private async put({ field, block, control, choices }: Found, value: string, resume: FilePart | null): Promise<string | null> {
    try {
      switch (field.kind) {
        case "text":
        case "textarea":
          type(control, value);
          return (control as HTMLInputElement).value === value ? null : "The page changed what was typed.";
        case "file":
          return value === RESUME_VALUE && resume ? attach(control as HTMLInputElement, resume) : "There is no file for this.";
        case "select": {
          const select = control as HTMLSelectElement;
          const option = [...select.options].find((item) => cleanLabel(item.text) === value);
          if (!option) return notOffered(value);
          select.selectedIndex = option.index;
          changed(select);
          return cleanLabel(select.options[select.selectedIndex]?.text ?? "") === value ? null : NOT_KEPT;
        }
        case "radio":
        case "checkboxes": {
          const texts = choices.map((choice) => cleanLabel(choiceText(choice)));
          for (const part of value.split("\n")) {
            const choice = choices[texts.indexOf(part)] as HTMLInputElement | undefined;
            if (!choice) return notOffered(part);
            if (!choice.checked) choice.click();
            if (!choice.checked) return NOT_KEPT;
          }
          return null;
        }
        case "yesno": {
          const button = choices.find((choice) => cleanLabel(textOf(choice)) === value);
          if (!button) return notOffered(value);
          if (button.getAttribute("aria-pressed") !== "true") button.click();
          return (await until(() => (button.getAttribute("aria-pressed") === "true" ? true : undefined), 500)) ? null : NOT_KEPT;
        }
        case "combobox": {
          await openMenu(control);
          if (control instanceof HTMLInputElement) type(control, value.slice(0, 40));
          const option = await until(() => openOptions().find((item) => cleanLabel(textOf(item)).toLowerCase() === value.toLowerCase()), 2500);
          if (!option) {
            if (control instanceof HTMLInputElement) type(control, "");
            key(control, "Escape");
            return notOffered(value);
          }
          mouse(option);
          const shown = (): string => `${textOf(block)} ${(control as HTMLInputElement).value ?? ""}`.toLowerCase();
          return (await until(() => (!openOptions().includes(option) && shown().includes(value.toLowerCase()) ? true : undefined), 800)) ? null : NOT_KEPT;
        }
        case "autocomplete": {
          control.focus();
          type(control, value);
          const place = value.split(",")[0]!.trim().toLowerCase();
          const options = await until(() => (openOptions().length ? openOptions() : undefined), 3000);
          if (!options) return null; // nothing to pick from: what was typed stays
          const option = options.find((item) => textOf(item).toLowerCase().includes(place));
          if (option) mouse(option);
          else key(control, "Escape");
          return option ? null : "None of the page's suggestions fits. Please choose one yourself.";
        }
        case "checkbox":
          return "Tick boxes are left for you.";
      }
    } catch (error) {
      return `It could not be filled: ${(error as Error).message.slice(0, 200)}`;
    }
  }
}

const NOT_KEPT = "The page did not keep the choice.";
const notOffered = (value: string): string => `The page does not offer "${value}".`;

const changed = (element: Element): void => {
  for (const name of ["input", "change"]) element.dispatchEvent(new Event(name, { bubbles: true }));
};

/** As typing does it: the site's own script hears about the new value. */
function type(control: HTMLElement, value: string): void {
  (control as HTMLInputElement).value = value;
  changed(control);
}

function attach(input: HTMLInputElement, { name, base64 }: FilePart): string | null {
  const bytes = Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0));
  const files = new DataTransfer();
  files.items.add(new File([bytes], name, { type: "application/pdf" }));
  input.files = files.files;
  changed(input);
  // Some sites take the file and empty the field again, so an empty field right after is no proof. The name on the page is.
  return input.files.length === 1 || document.body.innerText.includes(name) ? null : "The page did not take the file. Please attach it yourself.";
}
