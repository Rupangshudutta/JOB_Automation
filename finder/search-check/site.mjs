/** The site's own search and score, bundled so that Node can run them: the check never copies their rules. */
import { build } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const src = fileURLToPath(new URL("../src", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "search-check-"));
const outfile = join(dir, "site.mjs");
await build({
  stdin: { contents: ["worker/search", "core/score", "core/skills", "core/text", "core/dedupe"].map((file) => `export * from "./${file}";`).join("\n"), resolveDir: src },
  bundle: true, format: "esm", platform: "node", outfile, logLevel: "error",
});
export const site = await import(pathToFileURL(outfile).href);
rmSync(dir, { recursive: true });
