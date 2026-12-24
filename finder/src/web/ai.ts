/** The two jobs the LLM does, both in the browser: read the resume, and re-rank the top matches. */
import { CandidateProfileSchema, LlmFitListSchema, type CandidateProfile, type JobMatch, type LlmFit } from "../core/types";
import type { OpenAiCompatibleProvider } from "./llm";

const MAX_RESUME_CHARS = 12_000;

const PROFILE_SYSTEM = `You read one resume and return the candidate's profile as JSON with exactly these keys:
headline (string or null), targetRoles (array of up to 5 job titles this person fits), skills (array of {name, evidence}
where evidence is the resume line that shows the skill), totalYears (number of years of professional work, or null),
seniority ("intern", "junior", "mid", "senior", "lead" or null), homeCountry (ISO alpha-2 code or null).
Use only facts written in the resume. Never add a skill that is not in the text. Do not include the person's name, email, phone or address.`;

export async function profileWithLlm(provider: OpenAiCompatibleProvider, resumeText: string): Promise<CandidateProfile> {
  const text = resumeText.slice(0, MAX_RESUME_CHARS);
  return provider.completeJson(PROFILE_SYSTEM, `RESUME:\n${text}`, CandidateProfileSchema);
}

const RANK_SYSTEM = `You score how well each job fits one candidate. Return JSON {"results": [{id, score, reasons, missing}]}
with one entry per job, using the job ids you were given. score is 0-100 (80+ strong fit, 60-79 worth applying, 40-59 stretch,
under 40 poor). reasons: up to 3 short reasons. missing: up to 5 must-have skills the candidate lacks.
Use only the facts given. Never assume a skill the profile does not list. Location is already checked; do not score it.`;

function profileSummary(profile: CandidateProfile): string {
  return [
    `Headline: ${profile.headline ?? "not stated"}`,
    `Target roles: ${profile.targetRoles.join(", ") || "not stated"}`,
    `Skills: ${profile.skills.map((skill) => skill.name).join(", ") || "none listed"}`,
    `Years of experience: ${profile.totalYears ?? "not stated"}`,
  ].join("\n");
}

/** Re-ranks the given matches in batches of 10. Jobs the model skips keep their code score. */
export async function rerankWithLlm(
  provider: OpenAiCompatibleProvider,
  profile: CandidateProfile,
  matches: readonly JobMatch[],
  onProgress: (done: number, total: number) => void,
): Promise<Map<string, LlmFit>> {
  const fits = new Map<string, LlmFit>();
  const ids = new Set(matches.map((match) => match.job.id));
  for (let start = 0; start < matches.length; start += 10) {
    const batch = matches.slice(start, start + 10);
    const jobs = batch
      .map((match) =>
        [
          `id: ${match.job.id}`,
          `title: ${match.job.title}`,
          `company: ${match.job.company}`,
          `skills found: ${[...match.matchedSkills, ...match.missingSkills].join(", ") || "none detected"}`,
          `description: ${match.job.excerpt}`,
        ].join("\n"),
      )
      .join("\n---\n");
    const result = await provider.completeJson(RANK_SYSTEM, `CANDIDATE:\n${profileSummary(profile)}\n\nJOBS:\n${jobs}`, LlmFitListSchema);
    for (const fit of result.results) if (ids.has(fit.id)) fits.set(fit.id, fit);
    onProgress(Math.min(start + 10, matches.length), matches.length);
  }
  return fits;
}

