/**
 * After a deploy: asks the live site which version it runs, until it is the one just deployed.
 * Usage: node scripts/check-live.mjs <file written by WRANGLER_OUTPUT_FILE_PATH>
 * The address and the version both come from that file, so nothing about the account is written here.
 */
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const TRIES = 12;
const WAIT_MS = Number(process.env.CHECK_LIVE_WAIT_MS ?? 10_000);

const entries = readFileSync(process.argv[2], "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
const deploy = entries.findLast((entry) => entry.type === "deploy");
const site = deploy?.targets?.find((target) => /^https?:\/\//.test(target));
if (!deploy?.version_id || !site) {
  console.log("::error::Wrangler did not report a version and a web address, so the live site could not be checked.");
  process.exit(1);
}

let last = "";
for (let attempt = 1; attempt <= TRIES; attempt++) {
  try {
    const response = await fetch(new URL("/api/health", site), { signal: AbortSignal.timeout(10_000) });
    const health = await response.json();
    if (response.ok && health.ok && health.version === deploy.version_id) {
      console.log(`Live: ${site} runs version ${health.version} with ${health.jobs} jobs.`);
      process.exit(0);
    }
    last = `HTTP ${response.status}, version ${health.version ?? "not given"}`;
  } catch (error) {
    last = error.cause?.message ?? error.message;
  }
  console.log(`Try ${attempt} of ${TRIES}: not the new version yet (${last}).`);
  if (attempt < TRIES) await sleep(WAIT_MS);
}
console.log(`::error::Cloudflare accepted the deploy, but ${site} does not serve version ${deploy.version_id} (last answer: ${last}).`);
process.exit(1);
