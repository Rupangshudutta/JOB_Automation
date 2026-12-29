/** What the model reads. The site has to use the same texts later, or this check says nothing about it. */
import { INTROS, SETS } from "./cases.mjs";
import { site } from "./site.mjs";

export const MODEL = "@cf/google/embeddinggemma-2";
export const DIMENSIONS = 256;
const OPENING = 1500;

const skillNames = (slugs) => slugs.split(" ").filter(Boolean).map((slug) => site.skillBySlug(slug).name).join(", ");
/** Title and skills first: they are facts we already found, while an opening can be a page about the company. */
export function jobText(job, { withSkills = true, intro = "" } = {}) {
  const skills = withSkills && job.skills ? `Skills: ${skillNames(job.skills)}. ` : "";
  return `title: ${job.title} | text: ${skills}${`${intro}${job.description}`.slice(0, OPENING)}`;
}
export function searchText(profile, { withSkills = true } = {}) {
  const skills = withSkills && profile.skills.length ? `. Skills: ${profile.skills.slice(0, 16).map((skill) => skill.name).join(", ")}` : "";
  return `task: search result | query: ${profile.targetRoles.join(", ")}${skills}`;
}

/** Every text to embed, by key. "plain" is what the site would send; the others show what each choice costs. */
export function texts() {
  const out = {};
  for (const { jobs, searches } of Object.values(SETS)) {
    jobs.forEach((job, i) => {
      const intro = INTROS[i % INTROS.length];
      out[`job/plain/${job.key}`] = jobText(job);
      out[`job/intro/${job.key}`] = jobText(job, { intro });
      out[`job/noskills/${job.key}`] = jobText(job, { withSkills: false });
      out[`job/introonly/${job.key}`] = jobText(job, { withSkills: false, intro });
    });
    for (const search of searches) {
      out[`search/plain/${search.name}`] = searchText(search.profile);
      out[`search/noskills/${search.name}`] = searchText(search.profile, { withSkills: false });
    }
  }
  return out;
}
