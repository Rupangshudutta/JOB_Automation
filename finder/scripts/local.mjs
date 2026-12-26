/**
 * Runs the whole site on this computer, for testing: Find jobs, Nana with a test sign-in, and a local database.
 * `start-nana.bat` in the main folder starts this. Nothing here touches the live site.
 *
 * Only what Node itself has is used, because the packages may not be installed yet.
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SITE = "http://localhost:8787"; // the extension knows this address too
const FIRST_SOURCES = 12;
const WAIT_MS = 5 * 60_000;
const windows = process.platform === "win32";
const root = fileURLToPath(new URL("../", import.meta.url));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const answers = async (path, options) => {
  const response = await fetch(`${SITE}${path}`, options);
  if (!response.ok) throw new Error(`The site answered with error ${response.status}.`);
  return response.json();
};
function stop(message) {
  console.error(`\n  ${message}\n`);
  process.exit(1);
}

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 9)) stop(`This needs Node.js 22.9 or newer, and here is ${process.versions.node}. Get it from https://nodejs.org.`);
if (await answers("/api/health").then(() => true, (error) => error.cause?.code !== "ECONNREFUSED")) stop(`Something already runs at ${SITE}. Close its window first.`);

const installed = `${root}node_modules/.package-lock.json`;
if (!existsSync(installed) || statSync(installed).mtimeMs < statSync(`${root}package-lock.json`).mtimeMs) {
  console.log("  Installing packages. The first time takes a few minutes.");
  if (spawnSync("npm", ["ci", "--no-audit", "--no-fund"], { cwd: root, stdio: "inherit", shell: windows }).status !== 0) stop("The packages could not be installed. See the message above.");
}

console.log("  Building the site and starting it. This takes a minute.");
const token = randomBytes(16).toString("hex"); // only to fill the job list below
const site = spawn(process.execPath, [`${root}node_modules/wrangler/bin/wrangler.js`, "dev", "--port", "8787", "--var", "NANA_DEV_SIGN_IN:yes", "--var", `ADMIN_TOKEN:${token}`], { cwd: root, stdio: ["ignore", "inherit", "inherit"] });
site.on("exit", (code) => stop(`The site stopped${code ? ` (code ${code}). See the message above.` : "."}`));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => (site.removeAllListeners("exit"), site.kill(), process.exit(0)));

let health;
for (const end = Date.now() + WAIT_MS; !health; await pause(1000)) {
  if (Date.now() > end) stop("The site did not start within 5 minutes.");
  health = await answers("/api/health").catch(() => undefined);
}

console.log(`\n  Ready: ${SITE}\n  Nana:  ${SITE}/nana/  (sign in as a tester with any name)\n  To stop, close this window.\n`);
if (!process.argv.includes("--no-open")) {
  const [command, ...rest] = windows ? ["cmd", "/c", "start", "", SITE] : [process.platform === "darwin" ? "open" : "xdg-open", SITE];
  spawn(command, rest, { stdio: "ignore", detached: true }).on("error", () => undefined).unref();
}

// Scheduled runs happen only on Cloudflare, so a new list is filled here. Later, Refresh in Nana asks for more.
if (!health.jobs) {
  console.log(`  The job list is empty, so ${FIRST_SOURCES} job sources are read now. You can use the site meanwhile.`);
  for (let n = 0; n < FIRST_SOURCES; n++) await answers("/api/admin/ingest", { method: "POST", headers: { Authorization: `Bearer ${token}` } }).catch(() => undefined);
  console.log(`  Jobs in the list: ${(await answers("/api/health").catch(() => health)).jobs}. Refresh in Nana asks more sources.`);
}
