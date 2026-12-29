/**
 * The versions of one job's resume: the one in use, a new one that waits for the person's choice, and older ones.
 *
 * All of them are saved together, so a choice is always made completely or not at all. Nothing here deletes a
 * version that the person has seen, except the oldest one when there are more than five.
 */
import type { ResumeContent } from "../agents/draft";
import type { ApplicationState } from "./applications";
import { MAX_OLDER, type ResumeVersion, type StoredResume } from "./profile-data";

/** After this, the employer's form has the resume. */
export const canImprove = (state: ApplicationState): boolean => state === "resume_ready" || state === "ready_to_apply";

function parts({ proposed, older, ...current }: StoredResume): { current: ResumeVersion; proposed: ResumeVersion | null; older: ResumeVersion[] } {
  return { current, proposed: proposed ?? null, older: older ?? [] };
}
const kept = (...versions: (ResumeVersion | null)[]): ResumeVersion[] => versions.filter((version) => version !== null).slice(0, MAX_OLDER);

/** A new version waits beside the one in use. */
export function propose(resume: StoredResume, version: ResumeVersion): StoredResume {
  const { current, proposed, older } = parts(resume);
  return { ...current, proposed: version, older: kept(proposed, ...older) };
}

export function useProposed(resume: StoredResume): StoredResume {
  const { current, proposed, older } = parts(resume);
  return proposed ? { ...proposed, older: kept(current, ...older) } : resume;
}

/** The person keeps the one in use. The new one can still be found among the older ones. */
export function keepCurrent(resume: StoredResume): StoredResume {
  const { current, proposed, older } = parts(resume);
  return { ...current, older: kept(proposed, ...older) };
}

export function goBackTo(resume: StoredResume, index: number): StoredResume {
  const { current, older } = parts(resume);
  const wanted = older[index];
  return wanted ? { ...wanted, older: kept(current, ...older.filter((version) => version !== wanted)) } : resume;
}

export interface Difference {
  before: string | null;
  after: string | null;
}

/** What a new version changes, line by line. A line without `before` came back, and one without `after` was taken out. */
export function differences(from: ResumeContent, to: ResumeContent): Difference[] {
  const lines = (content: ResumeContent): Map<string, string> =>
    new Map([
      ["summary", content.summary],
      ...content.entries.flatMap((entry) => entry.groups.flatMap((group) => group.bullets.map((bullet) => [bullet.sourceId, bullet.text] as const))),
      ...content.additional.map((line) => [`own ${line}`, line] as const),
      ...(content.learning ?? []).map((skill) => [`learning ${skill}`, `Currently learning: ${skill}`] as const),
      ...content.skillGroups.flatMap((group) => group.skills.map((skill) => [`skill ${skill}`, `Skill: ${skill}`] as const)),
    ]);
  const [before, after] = [lines(from), lines(to)];
  return [...new Set([...before.keys(), ...after.keys()])]
    .map((key) => ({ before: before.get(key) || null, after: after.get(key) || null }))
    .filter((line) => line.before !== line.after);
}
