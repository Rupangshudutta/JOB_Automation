/** Which pages have a form the extension knows. The manifest (scripts/build-extension.mjs) lists the same ones. */
import type { FormSite } from "../agents/form-text";

export function siteOf({ hostname }: Pick<Location, "hostname">): FormSite | null {
  if (/(^|\.)greenhouse\.io$/.test(hostname)) return "greenhouse";
  if (/^jobs(\.eu)?\.lever\.co$/.test(hostname)) return "lever";
  if (hostname === "jobs.ashbyhq.com") return "ashby";
  return null;
}
