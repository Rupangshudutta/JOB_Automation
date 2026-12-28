/**
 * What Nana's page and the browser extension say to each other.
 *
 * The extension is only hands: it opens the form, says what it asks, and puts in what Nana's page decided. It has no
 * answers of its own, and gets one application at a time.
 */
import type { FormField } from "../agents/form";

export interface Value {
  index: number;
  value: string;
}
export interface FilePart {
  name: string;
  /** The PDF as base64, because messages between browser parts carry only text. */
  base64: string;
}
export interface FillResult {
  label: string;
  ok: boolean;
  /** Why it did not work, in words for the person. */
  detail: string;
}

/** From Nana's page. `job` is the application's id. */
export type Request =
  | { type: "hello" }
  /** Opens the form, or the posting that leads to it. `about` names the job for the person. */
  | { type: "open"; job: string; url: string; about: string }
  /** The job the person looks at now. The extension's button is for this one, unless it is pressed in a tab of another. */
  | { type: "current"; job: string; about: string }
  | { type: "fill"; job: string; values: Value[]; resume: FilePart | null }
  /** Nothing more to fill for now: what the bar on the form should say. */
  | { type: "say"; job: string; text: string; back: boolean }
  /** Brings the tab with the form to the front. */
  | { type: "show"; job: string };

/** To Nana's page. */
export type Answer =
  | { type: "hello"; version: string }
  | { type: "fields"; job: string; fields: FormField[] }
  /** `fields` is the form read again, because an answer can bring up new questions. */
  | { type: "filled"; job: string; results: FillResult[]; fields: FormField[] }
  | { type: "closed"; job: string }
  | { type: "problem"; job: string; reason: string };

/** What the button in the browser's toolbar tells a page: fill this form, for this job. */
export interface Press {
  job: string;
  about: string;
  /** False when the form may be another job's. Then the person is asked first. */
  sure: boolean;
}

/** Marks our messages among everything else that is posted on a page. */
export const TO_EXTENSION = "nana:to-extension";
export const FROM_EXTENSION = "nana:from-extension";
