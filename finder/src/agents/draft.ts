/**
 * One tailored resume: what the AI returns (a draft), and the resume built from it (the content).
 *
 * A draft holds only a summary, reworded bullets that each name their source, and an order of skills. Titles,
 * employers, dates and schools are always copied from the fact store, so an AI cannot change them at all.
 */
import { z } from "zod";
import { bulletSources, type Entry, type FactStore } from "./facts";

export const TailorDraftSchema = z.object({
  summary: z.string().trim(),
  entries: z.array(z.object({ entryId: z.string(), bullets: z.array(z.object({ sourceId: z.string(), text: z.string().trim() })) })),
  skillsFirst: z.array(z.string().trim()).default([]),
});
export type TailorDraft = z.infer<typeof TailorDraftSchema>;

/** A bullet keeps the line it came from, so the person can compare the two. */
export interface ContentBullet {
  sourceId: string;
  text: string;
  sourceText: string;
  changed: boolean;
}
export interface ContentGroup {
  name: string | null;
  subtitle: string | null;
  bullets: ContentBullet[];
}
export interface ContentEntry extends Omit<Entry, "groups" | "start"> {
  groups: ContentGroup[];
}
export interface ResumeContent {
  headline: string | null;
  /** The job applied for, printed under the name. */
  targetRole: string | null;
  summary: string;
  sourceSummary: string;
  skillGroups: { category: string; skills: string[] }[];
  entries: ContentEntry[];
  education: FactStore["education"];
  certifications: string[];
  /** In the person's own words, from their answers. No AI rewrites these. */
  additional: string[];
  /** Skills the person is learning now, in a line of their own. Missing in resumes made before there was such an answer. */
  learning?: string[];
}

const oneLine = (value: string): string => value.replace(/\s+/g, " ").trim();

/** Entries, groups and skills stay in the resume's own order. Only bullets inside a group, and skills the draft puts first, move. */
export function buildContent(draft: TailorDraft, facts: FactStore): ResumeContent {
  const sources = bulletSources(facts);
  const drafted = new Map(draft.entries.map((entry) => [entry.entryId, entry]));
  const entries = facts.entries.flatMap((entry): ContentEntry[] => {
    const bullets = drafted.get(entry.id)?.bullets;
    if (!bullets) return [];
    const groups = entry.groups.flatMap((group): ContentGroup[] => {
      const own = bullets.flatMap(({ sourceId, text }): ContentBullet[] => {
        const source = sources.get(sourceId);
        if (source?.group.id !== group.id) return [];
        const written = oneLine(text);
        return [{ sourceId, text: written, sourceText: source.bullet.text, changed: written !== source.bullet.text }];
      });
      return own.length ? [{ name: group.name, subtitle: group.subtitle, bullets: own }] : [];
    });
    return [{ id: entry.id, kind: entry.kind, title: entry.title, organization: entry.organization, location: entry.location, dates: entry.dates, groups }];
  });

  const place = new Map(draft.skillsFirst.map((skill, index) => [skill.toLowerCase(), index]));
  const rank = (skill: string): number => place.get(skill.toLowerCase()) ?? place.size;
  const confirmed = facts.confirmed.filter((item) => item.has);
  const learning = facts.confirmed.filter((item) => !item.has && item.learning).map((item) => item.skill);
  const skillGroups = facts.skillGroups.map((group) => ({ category: group.category, skills: [...group.skills].sort((a, b) => rank(a) - rank(b)) }));
  if (confirmed.length) skillGroups.push({ category: "Additional", skills: confirmed.map((item) => item.skill) });

  return {
    headline: facts.headline,
    targetRole: null,
    summary: oneLine(draft.summary),
    sourceSummary: facts.summary,
    skillGroups,
    entries,
    education: facts.education,
    certifications: facts.certifications,
    additional: confirmed.flatMap(({ skill, detail }) => (detail ? [detail.toLowerCase().includes(skill.toLowerCase()) ? detail : `${skill}: ${detail}`] : [])),
    ...(learning.length && { learning }),
  };
}

/** The resume exactly as it is: the starting point that a tailored one has to beat. */
export function untouchedDraft(facts: FactStore): TailorDraft {
  return {
    summary: facts.summary,
    entries: facts.entries.map((entry) => ({
      entryId: entry.id,
      bullets: entry.groups.flatMap((group) => group.bullets.map((bullet) => ({ sourceId: bullet.id, text: bullet.text }))),
    })),
    skillsFirst: [],
  };
}

/** Where skills are shown in use: the summary, the bullets, and the person's own details. */
export function experienceText(content: ResumeContent): string {
  const groups = content.entries.flatMap((entry) => entry.groups);
  return [
    content.summary,
    ...groups.flatMap((group) => group.bullets.map((bullet) => bullet.text)),
    ...content.additional,
    ...groups.flatMap((group) => [group.name, group.subtitle]),
  ].filter(Boolean).join("\n");
}

/** Everything a tracking system reads in the finished resume, apart from the contact lines. */
export function resumeText(content: ResumeContent): string {
  return [
    content.headline,
    content.targetRole,
    experienceText(content),
    ...content.skillGroups.map((group) => group.skills.join(", ")),
    content.learning?.join(", "),
    ...content.entries.map((entry) => `${entry.title} ${entry.organization ?? ""}`),
    ...content.education.map((item) => `${item.degree} ${item.institution}`),
    ...content.certifications,
  ].filter(Boolean).join("\n");
}
