/**
 * Finds the questions on an application form that Nana has no layout for: Workday, iCIMS, a company's own page.
 *
 * It goes by what every form has, not by one site's class names: the controls, their labels, and the part of the page
 * that belongs to one control alone. Sign-in and sign-up forms, search boxes and hidden traps are left alone.
 */
import type { FieldKind } from "../agents/form";

export interface Question {
  kind: FieldKind;
  /** The part of the page that belongs to this question alone. */
  block: Element;
  control: HTMLElement;
  /** The inputs behind the options, in the same order. */
  choices: HTMLElement[];
  /** The title as the page writes it, with its marks for "required". */
  title: string;
  /** Something is in it already. */
  has: boolean;
}

const CONTROLS = "input, select, textarea, [role=combobox], button[aria-haspopup=listbox]";
const NOT_A_FORM = "nav, header, footer, [role=navigation], [role=banner], [role=contentinfo], [role=search], [aria-hidden=true]";
const NOT_A_QUESTION: ReadonlySet<string> = new Set(["hidden", "submit", "button", "reset", "image", "password", "search", "range", "color"]);
const TRAP = /captcha|honeypot|leave (?:this|it) (?:field )?(?:blank|empty)/i;
/** What a drop-down says before anything is chosen. */
const NOTHING_CHOSEN = /^(?:$|-+$|-+ ?\w.* ?-+$|select\b|choose\b|please\b|none selected|search$)/i;
const DATES: Readonly<Record<string, string>> = { date: "YYYY-MM-DD", month: "YYYY-MM" };
const FILE_NAME = /\.(?:pdf|docx?|rtf|txt)\b/i;

const visible = (element: Element): boolean => element.getClientRects().length > 0;
const typeOf = (element: Element): string => (element instanceof HTMLInputElement ? element.type : "");
const isTick = (element: Element): boolean => typeOf(element) === "radio" || typeOf(element) === "checkbox";
export const nothingChosen = (text: string): boolean => NOTHING_CHOSEN.test(text.trim());

/** The words in an element, without what controls and menus show. */
function wordsIn(element: Element): string {
  const words: string[] = [];
  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) words.push(node.textContent ?? "");
    else if (node instanceof Element && !node.matches("select, textarea, button, script, style, svg, [role=listbox], [role=option], [role=combobox], [role=alert]")) node.childNodes.forEach(walk);
  };
  element.childNodes.forEach(walk);
  return words.join(" ").replace(/\s+/g, " ").trim();
}

const byIds = (control: Element, name: string): string => {
  const ids = (control.getAttribute(name) ?? "").split(/\s+/).filter((id) => id && id !== control.id);
  return ids.map((id) => document.getElementById(id)).map((item) => (item ? wordsIn(item) : "")).join(" ").trim();
};
/** The label of one input: tied to it, or around it. */
export function labelOf(control: Element): string {
  const tied = control.id ? document.querySelector(`label[for="${CSS.escape(control.id)}"]`) : null;
  const label = tied ?? control.closest("label");
  return (label && wordsIn(label)) || byIds(control, "aria-labelledby") || control.getAttribute("aria-label")?.trim() || "";
}

const scopeOf = (control: Element): Element => control.closest("form") ?? document.body;
/** A form that wants a password signs a person in or up. That is theirs to do. */
const signsIn = (scope: Element): boolean => [...scope.querySelectorAll("input[type=password]")].some(visible);

function isQuestion(control: Element): boolean {
  if (NOT_A_QUESTION.has(typeOf(control)) || control.closest(NOT_A_FORM)) return false;
  if (control instanceof HTMLButtonElement && control.type !== "button") return false; // pressing it would send the form
  if (control.querySelector(CONTROLS)) return false; // only a frame around the real one
  if (TRAP.test(`${control.id} ${control.getAttribute("name") ?? ""} ${labelOf(control)}`)) return false;
  // Pages often hide the real file input or tick behind a prettier one.
  if (typeOf(control) === "file" || isTick(control)) return visible(control) || visible(control.closest("label") ?? control.parentElement ?? control);
  if (!visible(control) || (control as HTMLInputElement).readOnly || (control as HTMLInputElement).disabled) return false;
  return control.getAttribute("tabindex") !== "-1" && control.getBoundingClientRect().right >= 0;
}

/** The largest part of the page that holds this question and no other. */
function blockOf(group: readonly Element[], all: readonly Element[]): Element {
  const scope = scopeOf(group[0]!);
  let block = group[0]!;
  while (block !== scope && block.parentElement && !all.some((other) => !group.includes(other) && block.parentElement!.contains(other))) block = block.parentElement;
  return block;
}

/** The nearest words around a question that has no label of its own. */
function wordsNear(control: Element, block: Element, without: readonly string[]): string {
  for (let place = control.parentElement; place; place = place.parentElement) {
    let words = wordsIn(place);
    for (const text of without) words = words.replace(text, " ");
    words = words.replace(/\s+/g, " ").trim();
    if (words) return words;
    if (place === block) break;
  }
  return "";
}

const kindOf = (control: HTMLElement, group: readonly HTMLElement[]): FieldKind => {
  if (control instanceof HTMLSelectElement) return "select";
  if (control instanceof HTMLTextAreaElement) return "textarea";
  const type = typeOf(control);
  if (type === "file" || type === "radio") return type;
  if (type === "checkbox") return group.length > 1 ? "checkboxes" : "checkbox";
  if (control.getAttribute("role") === "combobox" || control instanceof HTMLButtonElement) return "combobox";
  return control.getAttribute("aria-autocomplete") === "list" ? "autocomplete" : "text";
};

function hasValue(control: HTMLElement, group: readonly HTMLElement[], block: Element): boolean {
  if (isTick(control)) return group.some((item) => (item as HTMLInputElement).checked);
  if (control instanceof HTMLSelectElement) return !nothingChosen(control.options[control.selectedIndex]?.text ?? "") && control.value !== "";
  if (typeOf(control) === "file") return Boolean((control as HTMLInputElement).files?.length) || FILE_NAME.test(wordsIn(block));
  if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement) return control.value.trim() !== "";
  return !nothingChosen(control.textContent ?? "");
}

/** "Upload" says nothing. Whether it wants the resume often stands a little above it. */
function fileTitle(control: Element, title: string): string {
  if (/resume|résumé|\bcv\b|cover|letter|portfolio|certificate|transcript|photo/i.test(title)) return title;
  for (let place = control.parentElement, steps = 0; place && steps < 5; place = place.parentElement, steps += 1) {
    const words = wordsIn(place).slice(0, 300);
    if (/cover letter/i.test(words)) break;
    if (/resume|résumé|\bcv\b/i.test(words)) return `Resume: ${title || "file"}`;
  }
  return title;
}

export function findQuestions(): Question[] {
  const signIns = new Map<Element, boolean>();
  const all = [...document.querySelectorAll<HTMLElement>(CONTROLS)].filter((control) => {
    if (!isQuestion(control)) return false;
    const scope = scopeOf(control);
    if (!signIns.has(scope)) signIns.set(scope, signsIn(scope));
    return !signIns.get(scope);
  });
  const groups = new Map<unknown, HTMLElement[]>();
  for (const control of all) {
    const name = isTick(control) ? control.getAttribute("name") : null;
    const key = name ? `${typeOf(control)} ${name}` : control;
    groups.set(key, [...(groups.get(key) ?? []), control]);
  }

  return [...groups.values()].map((group) => {
    const control = group[0]!;
    const kind = kindOf(control, group);
    const block = blockOf(group, all);
    const choices = isTick(control) ? group : [];
    let title: string;
    if (kind === "radio" || kind === "checkboxes") {
      const set = control.closest("fieldset, [role=radiogroup], [role=group]");
      const own = set && !all.some((other) => !group.includes(other) && set.contains(other)) ? set : null;
      const legend = own?.querySelector("legend");
      title = (legend && wordsIn(legend)) || (own && (byIds(own, "aria-labelledby") || own.getAttribute("aria-label"))) || wordsNear(control, block, group.map(labelOf));
    } else title = labelOf(control) || wordsNear(control, block, []) || control.getAttribute("placeholder") || (control.getAttribute("name") ?? "").replace(/[_\-[\].]+/g, " ");
    if (kind === "file") title = fileTitle(control, title);
    const pattern = DATES[typeOf(control)];
    return { kind, block, control, choices, title: pattern ? `${title.replace(/[\s*✱]+$/, "")} (${pattern})${/[*✱]\s*$/.test(title) ? " *" : ""}` : title, has: hasValue(control, group, block) };
  });
}

/** How many questions this page has, and whether it wants a sign-in first. */
export function look(): { questions: number; signIn: boolean } {
  return { questions: findQuestions().filter((question) => question.kind !== "checkbox").length, signIn: signsIn(document.body) };
}
