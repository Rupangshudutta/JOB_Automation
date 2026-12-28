/**
 * Builds the browser extension into dist/extension (to load by hand) and dist/web/nana-extension.zip (the download on
 * the site). Runs after `vite build`, which empties dist/web.
 */
import { build } from "esbuild";
import JSZip from "jszip";
import { cp, mkdir, rm, writeFile, readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
/** Where Nana lives. Put your own address in NANA_SITE when you deploy a copy. */
const site = (process.env.NANA_SITE ?? "https://job-finder.rupangshusu.workers.dev").replace(/\/+$/, "");
const out = `${root}dist/extension`;
const forms = ["https://*.greenhouse.io/*", "https://jobs.lever.co/*", "https://jobs.eu.lever.co/*", "https://jobs.ashbyhq.com/*"];

const sizes = [16, 32, 48, 128];

const manifest = {
  manifest_version: 3,
  name: "Nana form filler",
  description: "Fills job application forms with the resume and answers you approved in Nana. You check and submit them yourself.",
  version: "1.1.0",
  minimum_chrome_version: "120",
  // activeTab: a page is only open to it once the person pressed its button there. It never asks for all sites.
  permissions: ["storage", "activeTab", "scripting"],
  action: { default_title: "Fill this form with Nana" },
  icons: Object.fromEntries(sizes.map((size) => [size, `icons/${size}.png`])),
  background: { service_worker: "background.js" },
  content_scripts: [
    { matches: [`${site}/nana/*`, "http://localhost:8787/nana/*"], js: ["nana-page.js"], run_at: "document_start" },
    { matches: forms, js: ["form-page.js"], run_at: "document_idle", all_frames: true },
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
  logLevel: "warning",
});
await writeFile(`${out}/manifest.json`, `${JSON.stringify(manifest, null, 2)}\n`);

await cp(`${root}src/extension/icons`, `${out}/icons`, { recursive: true });

const zip = new JSZip();
// A fixed date, so that the same code always gives the same file.
const files = (await readdir(out, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => `${entry.parentPath}/${entry.name}`.slice(out.length + 1));
for (const name of files.sort()) zip.file(`nana-extension/${name}`, await readFile(`${out}/${name}`), { date: new Date(Date.UTC(2026, 0, 1)), createFolders: false });
await mkdir(`${root}dist/web`, { recursive: true });
await writeFile(`${root}dist/web/nana-extension.zip`, await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" }));
