import assert from "node:assert/strict";
import { test } from "node:test";
import { manualKey, scheduleKey, windowStart } from "../src/discovery/schedule.js";

const at = (iso: string) => new Date(iso);

test("windows start on round UTC times", () => {
  assert.equal(windowStart(30, at("2026-11-06T10:47:12Z")).toISOString(), "2026-11-06T10:30:00.000Z");
  assert.equal(windowStart(360, at("2026-11-06T10:47:12Z")).toISOString(), "2026-11-06T06:00:00.000Z");
  assert.equal(windowStart(720, at("2026-11-06T10:47:12Z")).toISOString(), "2026-11-06T00:00:00.000Z");
});

test("ticks inside one window share a key; the next window gets a new one", () => {
  const early = scheduleKey("discover.remoteok", 60, at("2026-11-06T10:01:00Z"));
  const late = scheduleKey("discover.remoteok", 60, at("2026-11-06T10:59:59Z"));
  const next = scheduleKey("discover.remoteok", 60, at("2026-11-06T11:00:00Z"));
  assert.equal(early, "discover.remoteok:2026-11-06T10:00:00.000Z");
  assert.equal(early, late);
  assert.notEqual(late, next);
});

test("company boards and manual runs get keys of their own", () => {
  const now = at("2026-11-06T10:47:12Z");
  assert.equal(scheduleKey("discover.ats", 360, now, "c1"), "discover.ats:c1:2026-11-06T06:00:00.000Z");
  assert.equal(manualKey("discover.wwr", now), "discover.wwr:manual:2026-11-06T10:47:00.000Z");
  assert.equal(manualKey("discover.ats", now, "c1"), "discover.ats:manual:c1:2026-11-06T10:47:00.000Z");
});
