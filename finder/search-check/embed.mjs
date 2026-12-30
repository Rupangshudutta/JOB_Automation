/**
 * Asks Workers AI for the vector of every test job and test search, and writes vectors.json.
 * Needs CLOUDFLARE_ACCOUNT_ID and a CLOUDFLARE_API_TOKEN that may use Workers AI. About 320 short texts, a few
 * dozen of the 10,000 free neurons a day. Only made-up searches and public job texts are sent.
 */
import { writeFileSync } from "node:fs";
import { DIMENSIONS, MODEL, texts } from "./texts.mjs";

/** One byte per number, scaled to the largest: a direction needs no more, and the file stays small enough for the repo. */
function pack(vector) {
  const largest = Math.max(...vector.map(Math.abs));
  return Buffer.from(Int8Array.from(vector, (value) => Math.round((value / largest) * 127)).buffer).toString("base64");
}

const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = process.env;
if (!account || !token) throw new Error("Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN.");
const all = Object.entries(texts());
const vectors = {};
let tokens = 0;
for (let at = 0; at < all.length; at += 25) {
  const batch = all.slice(at, at + 25);
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${MODEL}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ input: batch.map(([, text]) => text), dimensions: DIMENSIONS }),
    signal: AbortSignal.timeout(60_000),
  });
  const body = await response.json();
  if (!response.ok || !body.success) {
    const why = (body.errors ?? []).map((error) => `${error.code} ${error.message}`).join("; ");
    console.log(`::error::Workers AI answered HTTP ${response.status}: ${why}. For 401 or 403, give the deploy token the permission Workers AI (Read and Edit).`);
    process.exit(1);
  }
  const { data, usage } = body.result;
  if (data?.length !== batch.length || data[0].embedding.length !== DIMENSIONS) throw new Error("Workers AI did not send one vector for each text.");
  tokens += usage?.total_tokens ?? 0;
  batch.forEach(([key], i) => (vectors[key] = pack(data[i].embedding)));
}
writeFileSync(new URL("vectors.json", import.meta.url), `${JSON.stringify(vectors, null, 0).replaceAll('","', '",\n"')}\n`);
console.log(`${all.length} vectors of ${DIMENSIONS} numbers, ${tokens} tokens.`);
