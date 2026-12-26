// Draws every Mermaid diagram in the docs as a PNG and an SVG in docs/diagrams, so each one shows everywhere,
// also in GitHub's phone app, where a live Mermaid block can fail with "Unable to render rich display".
//
// The Mermaid code in the .md file is the only source. Each block must have its picture above it:
//   [![Title](docs/diagrams/name.png)](docs/diagrams/name.svg)
//
//   node scripts/diagrams.mjs           draw the diagrams that changed (add --all for every one). Needs internet:
//                                       npx downloads mermaid-cli and its Chrome. Add --no-sandbox when running as root.
//   node scripts/diagrams.mjs --check   only check that every picture matches its code (CI runs this, no downloads)
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "docs/diagrams");
const MANIFEST = join(OUT, "drawn.json");
const CLI = "@mermaid-js/mermaid-cli@12.2.0";
const DOCS = [
  "README.md",
  "finder/README.md",
  "Nana/README.md",
  ...readdirSync(join(ROOT, "Nana/docs")).filter((f) => f.endsWith(".md")).map((f) => `Nana/docs/${f}`),
];
const flags = new Set(process.argv.slice(2));

const problems = [];
const diagrams = new Map(); // picture name -> Mermaid code
for (const doc of DOCS) {
  const text = readFileSync(join(ROOT, doc), "utf8").replaceAll("\r\n", "\n");
  const folder = relative(join(ROOT, dirname(doc)), OUT).replaceAll("\\", "/");
  let from = 0;
  for (const block of text.matchAll(/^```mermaid\n([\s\S]*?)^```$/gm)) {
    // Only the text since the block before, so one picture can't stand for two blocks.
    const above = text.slice(from, block.index);
    from = block.index + block[0].length;
    const line = text.slice(0, block.index).split("\n").length;
    const picture = [...above.matchAll(/^\[!\[[^\]\n]+\]\(([^)\n]+)\.png\)\]\(([^)\n]+)\.svg\)$/gm)].at(-1);
    const name = picture && basename(picture[1]);
    if (!picture || picture[1] !== picture[2] || picture[1] !== `${folder}/${name}`) {
      problems.push(`${doc}:${line} needs its picture above it: [![Title](${folder}/name.png)](${folder}/name.svg)`);
    } else if (diagrams.has(name)) {
      problems.push(`${doc}:${line} uses the picture name "${name}" a second time`);
    } else {
      diagrams.set(name, block[1]);
    }
  }
}
if (problems.length) stop(problems);

const drawn = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, "utf8")) : {};
const config = readFileSync(join(OUT, "mermaid.config.json"), "utf8").replaceAll("\r\n", "\n");
const now = Object.fromEntries(
  [...diagrams].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, code]) => [name, createHash("sha256").update(`${CLI}\n${config}\n${code}`).digest("hex")]),
);
const isCurrent = (name) => drawn[name] === now[name] && existsSync(join(OUT, `${name}.png`)) && existsSync(join(OUT, `${name}.svg`));
const leftover = readdirSync(OUT).filter((f) => /\.(png|svg)$/.test(f) && !diagrams.has(f.slice(0, -4)));

if (flags.has("--check")) {
  for (const name of diagrams.keys()) if (!isCurrent(name)) problems.push(`docs/diagrams/${name} is missing or older than its Mermaid code`);
  for (const file of leftover) problems.push(`docs/diagrams/${file} belongs to no diagram`);
  if (problems.length) stop([...problems, "Run: node scripts/diagrams.mjs"]);
  console.log(`${diagrams.size} diagrams, every picture matches its code`);
} else {
  const todo = [...diagrams].filter(([name]) => flags.has("--all") || !isCurrent(name));
  const temp = mkdtempSync(join(tmpdir(), "diagrams-"));
  try {
    const args = ["-y", CLI, "-q", "-b", "white", "-c", join(OUT, "mermaid.config.json")];
    if (flags.has("--no-sandbox")) {
      writeFileSync(join(temp, "chrome.json"), JSON.stringify({ args: ["--no-sandbox"] }));
      args.push("-p", join(temp, "chrome.json"));
    }
    // Windows needs a shell to start npx. No argument holds text from a document.
    const run = (...more) => promisify(execFile)("npx", [...args, ...more], { shell: process.platform === "win32" });
    for (const [name, code] of todo) {
      const source = join(temp, `${name}.mmd`);
      writeFileSync(source, code);
      await Promise.all([run("-i", source, "-o", join(OUT, `${name}.svg`)), run("-s", "2", "-i", source, "-o", join(OUT, `${name}.png`))]);
      console.log(`drawn ${name}`);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  for (const file of leftover) rmSync(join(OUT, file));
  writeFileSync(MANIFEST, `${JSON.stringify(now, null, 2)}\n`);
  console.log(`${todo.length} drawn, ${diagrams.size - todo.length} already up to date`);
}

function stop(lines) {
  for (const line of lines) console.error(line);
  process.exit(1);
}
