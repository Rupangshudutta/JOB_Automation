import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { NANA_ROOT } from "../src/config.js";
import {
  APPLICATION_STATUSES,
  type ApplicationStatus,
  canTransition,
  nextStatuses,
  transitionError,
} from "../src/jobs/state-machine.js";

test("a job waiting for review can be approved or rejected", () => {
  assert.ok(canTransition("pending_review", "approved"));
  assert.ok(canTransition("pending_review", "rejected"));
});

test("you can change your mind until tailoring starts", () => {
  assert.ok(canTransition("approved", "rejected"));
  assert.ok(canTransition("rejected", "approved"));
  assert.equal(canTransition("tailoring", "rejected"), false);
});

test("steps cannot be skipped, and the error says what is allowed", () => {
  assert.equal(canTransition("pending_review", "submitted"), false);
  assert.equal(canTransition("approved", "ready_to_submit"), false);
  assert.match(transitionError("pending_review", "submitted") ?? "", /can go to: approved, rejected/);
});

test("a filled form can be filled again, and you can always say you applied yourself", () => {
  assert.ok(canTransition("ready_to_submit", "filling"));
  assert.ok(canTransition("manual_required", "filling"));
  assert.ok(canTransition("ready_to_apply", "submitted"));
  assert.equal(canTransition("filling", "submitted"), false); // never while Nana is still typing
});

test("closed is final", () => {
  assert.deepEqual(nextStatuses("closed"), []);
  assert.match(transitionError("closed", "approved") ?? "", /closed is final/);
});

test("every status can be reached from pending_review", () => {
  const seen = new Set<ApplicationStatus>(["pending_review"]);
  const toVisit: ApplicationStatus[] = ["pending_review"];
  for (let status = toVisit.shift(); status; status = toVisit.shift()) {
    for (const next of nextStatuses(status)) {
      if (!seen.has(next)) {
        seen.add(next);
        toVisit.push(next);
      }
    }
  }
  assert.deepEqual([...seen].sort(), [...APPLICATION_STATUSES].sort());
});

test("the statuses match the CHECK constraint in the database schema", () => {
  const sql = readFileSync(path.join(NANA_ROOT, "db", "migrations", "0001_init.sql"), "utf8");
  const table = sql.slice(sql.indexOf("CREATE TABLE applications ("), sql.indexOf("CREATE TABLE application_events"));
  const check = table.slice(table.indexOf("CHECK (status IN ("));
  const inDatabase = [...check.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]);
  assert.deepEqual(inDatabase.sort(), [...APPLICATION_STATUSES].sort());
});
