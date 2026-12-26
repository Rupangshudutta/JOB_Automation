/**
 * Builds the browser extension into dist/extension (to load by hand) and dist/web/nana-extension.zip (the download on
 * the site). Runs after `vite build`, which empties dist/web.
 *
 * `--test` also lets it work on saved forms at http://localhost:8098/<site>. Such a build never goes into the site.
 */
import { build } from "esbuild";
import JSZip from "jszip";
import { mkdir, rm, writeFile, readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const test = process.argv.includes("--test");
/** Where Nana lives. Put your own address in NANA_SITE when you deploy a copy. */
const site = (process.env.NANA_SITE ?? "https://job-finder.rupangshusu.workers.dev").replace(/\/+$/, "");
const out = `${root}dist/${test ? "extension-test" : "extension"}`;
const forms = ["https://*.greenhouse.io/*", "https://jobs.lever.co/*", "https://jobs.eu.lever.co/*", "https://jobs.ashbyhq.com/*", ...(test ? ["http://localhost:8098/*"] : [])];

const manifest = {
  manifest_version: 3,
  name: "Nana form filler",
  description: "Fills job application forms on Greenhouse, Lever and Ashby with the answers you approved in Nana. You check and submit them yourself.",
  version: "1.0.0",
  minimum_chrome_version: "120",
  permissions: ["storage"],
  background: { service_worker: "background.js" },
  content_scripts: [
    { matches: [`${site}/nana/*`, "http://localhost:8787/nana/*"], js: ["nana-page.js"], run_at: "document_start" },
    { matches: forms, js: ["form-page.js"], run_at: "document_idle" },
  ],
};

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await build({
  entryPoints: ["background", "nana-page", "form-page"].map((name) => `${root}src/extension/${name}.ts`),
  outdir: out,
  bundle: true,
  format: "iife",
  target: "chrome120",
  define: { TEST_FORMS: String(test) },
  logLevel: "warning",
});
await writeFile(`${out}/manifest.json`, `${JSON.stringify(manifest, null, 2)}\n`);

if (!test) {
  const zip = new JSZip();
  // A fixed date, so that the same code always gives the same file.
  for (const name of (await readdir(out)).sort()) zip.file(`nana-extension/${name}`, await readFile(`${out}/${name}`), { date: new Date(Date.UTC(2026, 0, 1)) });
  await mkdir(`${root}dist/web`, { recursive: true });
  await writeFile(`${root}dist/web/nana-extension.zip`, await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" }));
}
