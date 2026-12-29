import { describe, expect, it } from "vitest";
import { buildContent, untouchedDraft } from "../src/agents/draft";
import { StoredResumeSchema, type ResumeVersion, type StoredResume } from "../src/core/profile-data";
import { canImprove, differences, goBackTo, keepCurrent, propose, useProposed } from "../src/core/resume-versions";
import { ASHA } from "./agents/people";

const content = buildContent(untouchedDraft(ASHA), ASHA);
const version = (score: number): ResumeVersion => ({ content, score, before: 50, missing: [], rounds: 1, tailored: true, note: null, factsFrom: 1 });
const scores = (resume: StoredResume) => [resume.score, resume.proposed?.score ?? null, (resume.older ?? []).map((item) => item.score)];

describe("the versions of a resume", () => {
  it("wait for a choice, and nothing the person saw is lost", () => {
    const both = propose(version(80), version(95));
    expect(scores(both)).toEqual([80, 95, []]);
    expect(scores(useProposed(both))).toEqual([95, null, [80]]);
    expect(scores(keepCurrent(both))).toEqual([80, null, [95]]);
    expect(scores(propose(both, version(97)))).toEqual([80, 97, [95]]);
    expect(scores(goBackTo(useProposed(both), 0))).toEqual([80, null, [95]]);
    expect(goBackTo(both, 7)).toBe(both);
  });

  it("are five older ones at most, and fit what the server takes", () => {
    let resume: StoredResume = version(1);
    for (let score = 2; score < 10; score++) resume = useProposed(propose(resume, version(score)));
    expect(scores(resume)).toEqual([9, null, [8, 7, 6, 5, 4]]);
    expect(StoredResumeSchema.parse(propose(resume, version(10)))).toEqual(propose(resume, version(10)));
  });

  it("can change until the employer's form has the resume", () => {
    expect((["resume_ready", "ready_to_apply", "filling", "ready_to_submit", "applied"] as const).map(canImprove)).toEqual([true, true, false, false, false]);
  });
});

it("shows what a new version changes", () => {
  const next = structuredClone(content);
  next.summary = "Shorter.";
  next.entries[0]!.groups[0]!.bullets.shift();
  next.learning = ["Kafka"];
  next.skillGroups[0]!.skills.push("Flow");
  expect(differences(content, next)).toEqual([
    { before: ASHA.summary, after: "Shorter." },
    { before: ASHA.entries[0]!.groups[0]!.bullets[0]!.text, after: null },
    { before: null, after: "Currently learning: Kafka" },
    { before: null, after: "Skill: Flow" },
  ]);
  expect(differences(content, structuredClone(content))).toEqual([]);
});
