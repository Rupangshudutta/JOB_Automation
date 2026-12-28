/** Which pages have a form the extension knows. The manifest (scripts/build-extension.mjs) lists the same ones. */
import type { FormSite } from "../agents/form-text";

export function siteOf({ hostname }: Pick<Location, "hostname">): FormSite | null {
  if (/(^|\.)greenhouse\.io$/.test(hostname)) return "greenhouse";
  if (/^jobs(\.eu)?\.lever\.co$/.test(hostname)) return "lever";
  if (hostname === "jobs.ashbyhq.com") return "ashby";
  return null;
}

/** The part of a known form's address that is this one opening's own, so that another job's form is never taken for it. */
export function openingOf(address: string): string | null {
  const url = new URL(address);
  const parts = url.pathname.split("/").filter(Boolean);
  switch (siteOf(url)) {
    case "greenhouse":
      return url.searchParams.get("token") ?? url.searchParams.get("gh_jid") ?? parts[parts.indexOf("jobs") + 1] ?? null;
    case "lever":
    case "ashby":
      return parts[1] ?? null;
    default:
      return null;
  }
}
