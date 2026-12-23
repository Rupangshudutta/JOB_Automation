import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../src/config.js";

const DATABASE_URL = "postgresql://nana:pw@127.0.0.1:5432/nana";

test("defaults: this machine only, port 3000, scheduler on, LLM off", () => {
  const config = loadConfig({ DATABASE_URL });
  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.port, 3000);
  assert.equal(config.schedulerEnabled, true);
  assert.equal(config.llmEnabled, false);
  assert.match(config.contractPath, /contracts[\\/]task-types\.json$/);
});

test("flags accept true/false, 1/0 and yes/no in any case", () => {
  assert.equal(loadConfig({ DATABASE_URL, NANA_SCHEDULER_ENABLED: "FALSE" }).schedulerEnabled, false);
  assert.equal(loadConfig({ DATABASE_URL, NANA_LLM_ENABLED: "1" }).llmEnabled, true);
});

test("a typo in a flag is an error, not a silent false", () => {
  assert.throws(() => loadConfig({ DATABASE_URL, NANA_SCHEDULER_ENABLED: "ture" }), /NANA_SCHEDULER_ENABLED: must be true or false/);
});

test("a missing or wrong DATABASE_URL points you at .env", () => {
  assert.throws(() => loadConfig({}), /check Nana\/\.env[\s\S]*DATABASE_URL/);
  assert.throws(() => loadConfig({ DATABASE_URL: "mysql://x" }), /must be a postgresql:\/\/ URL/);
});
