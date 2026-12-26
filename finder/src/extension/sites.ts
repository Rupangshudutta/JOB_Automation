/** Which pages have a form the extension knows. The manifest (scripts/build-extension.mjs) lists the same ones. */
import type { FormSite } from "../agents/form-text";

/** Set by the build for trying the extension on saved copies of forms (scripts/build-extension.mjs --test). */
declare const TEST_FORMS: boolean;

export function siteOf({ hostname, pathname }: Pick<Location, "hostname" | "pathname">): FormSite | null {
  if (/(^|\.)greenhouse\.io$/.test(hostname)) return "greenhouse";
  if (/^jobs(\.eu)?\.lever\.co$/.test(hostname)) return "lever";
  if (hostname === "jobs.ashbyhq.com") return "ashby";
  if (typeof TEST_FORMS !== "undefined" && TEST_FORMS && hostname === "localhost") return (/^\/(greenhouse|lever|ashby)/.exec(pathname)?.[1] as FormSite | undefined) ?? null;
  return null;
}
