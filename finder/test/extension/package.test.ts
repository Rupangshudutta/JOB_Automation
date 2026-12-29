/** The download that a person unzips and loads into Chrome or Edge by hand. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

interface Manifest {
  icons: Record<string, string>;
  background: { service_worker: string };
  content_scripts: { js: string[] }[];
}

describe("the extension's download", () => {
  let dist: string;
  let zip: JSZip;

  beforeAll(async () => {
    dist = mkdtempSync(join(tmpdir(), "nana-extension-"));
    execFileSync(process.execPath, ["scripts/build-extension.mjs", dist], { cwd: process.cwd() });
    zip = await JSZip.loadAsync(readFileSync(join(dist, "web/nana-extension.zip")));
  }, 30_000);
  afterAll(() => rmSync(dist, { recursive: true, force: true }));

  it("has the manifest at its top, so that the unzipped folder itself can be loaded", async () => {
    const manifest = JSON.parse(await zip.file("manifest.json")!.async("string")) as Manifest;
    const named = [...Object.values(manifest.icons), manifest.background.service_worker, ...manifest.content_scripts.flatMap((script) => script.js)];
    for (const name of named) expect(zip.file(name), name).not.toBeNull();
  });

  it("holds the same files as the folder for loading by hand", () => {
    const folder = readdirSync(join(dist, "extension"), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
    expect(Object.values(zip.files).filter((file) => !file.dir)).toHaveLength(folder.length);
  });
});
