/**
 * Builds Nana's screen into dist/web/nana, next to Find jobs. Runs after `vite build`, which empties dist/web.
 * Installs Nana's packages first when they are missing or older than the lock file, so `wrangler deploy` and
 * `wrangler dev` work after one `npm ci` in finder/.
 */
import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../nana/", import.meta.url));
const run = (...args) => {
  const { status } = spawnSync("npm", args, { cwd, stdio: "inherit", shell: process.platform === "win32" });
  if (status !== 0) process.exit(status ?? 1);
};

const installed = `${cwd}node_modules/.package-lock.json`;
if (!existsSync(installed) || statSync(installed).mtimeMs < statSync(`${cwd}package-lock.json`).mtimeMs) run("ci", "--no-audit", "--no-fund");
run("run", "build");
