/** The two jobs the LLM does, both in the browser: read the resume, and re-rank the top matches. */
import { CandidateProfileSchema, LlmFitListSchema, type CandidateProfile, type JobMatch, type LlmFit } from "../core/types";
import { THINKING_TOKENS, type OpenAiCompatibleProvider } from "./llm";

const MAX_RESUME_CHARS = 12_000;
const MIN_RESUME_CHARS = 3_000;
/** Rough and on the safe side: resumes are full of names and symbols, which take more tokens than plain English. */
const CHARS_PER_TOKEN = 3;
/** Room kept for our instructions (about 250 tokens) and for the answer. */
const PROFILE_RESERVE_TOKENS = 1_250;

const CLOUD_RANK = { jobs: 30, batch: 10 };
/** A local model may need a minute or more per job, so it gets fewer jobs, in batches that show progress. */
const LOCAL_RANK = { jobs: 10, batch: 5 };

const PROFILE_SYSTEM = `You read one resume and return the candidate's profile as JSON with exactly these keys:
headline (string or null), targetRoles (array of up to 5 job titles this person fits), skills (array of {name, evidence}
where evidence is up to 12 words from the resume line that shows the skill), totalYears (number of years of professional work, or null),
seniority ("intern", "junior", "mid", "senior", "lead" or null), homeCountry (ISO alpha-2 code or null).
Use only facts written in the resume. Never add a skill that is not in the text. Do not include the person's name, email, phone or address.`;

/** How much of the resume fits, given how many tokens the model can hold (null = no limit that matters). */
export function resumeCharsFor(contextTokens: number | null): number {
  if (contextTokens === null) return MAX_RESUME_CHARS;
  const room = (contextTokens - PROFILE_RESERVE_TOKENS - THINKING_TOKENS) * CHARS_PER_TOKEN;
  return Math.min(MAX_RESUME_CHARS, Math.max(MIN_RESUME_CHARS, room));
}

/** Takes email addresses and phone numbers out of text that goes to a cloud provider: the profile needs neither. */
export function withoutContacts(text: string): string {
  return text
    .replace(/[^\s@<>()|,;:]+@[^\s@<>()|,;:]+\.[a-z]{2,}/gi, "[email]")
    .replace(/\+?\(?\d[\d \t().-]{8,}\d/g, (found) => {
      const digits = found.replace(/\D/g, "").length;
      // "2019 - 2021 2021 - 2023" is a work history, not a phone number.
      return digits >= 10 && digits <= 14 && !/\b(19|20)\d\d\b/.test(found) ? "[phone]" : found;
    });
}

/** Returns the profile and how many characters of the resume were read, so the page can say when it was cut. */
export async function profileWithLlm(provider: OpenAiCompatibleProvider, resumeText: string): Promise<{ profile: CandidateProfile; readChars: number }> {
  const text = resumeText.slice(0, resumeCharsFor(await provider.contextTokens()));
  return { profile: await provider.completeJson(PROFILE_SYSTEM, `RESUME:\n${provider.local ? text : withoutContacts(text)}`, CandidateProfileSchema), readChars: text.length };
}

const RANK_SYSTEM = `You score how well each job fits one candidate. Return JSON {"results": [{id, score, reasons, missing}]}
with one entry per job, using the job ids you were given, as strings. score is 0-100 (80+ strong fit, 60-79 worth applying, 40-59 stretch,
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

/**
 * Re-ranks the best of the given matches in batches, handing over each batch as it finishes, so an error
 * or a Stop halfway keeps the work already done. Jobs the model skips keep their code score.
 */
export async function rerankWithLlm(
  provider: OpenAiCompatibleProvider,
  profile: CandidateProfile,
  matches: readonly JobMatch[],
  onBatch: (fits: Map<string, LlmFit>, done: number, total: number) => void,
): Promise<void> {
  const { jobs, batch: size } = provider.local ? LOCAL_RANK : CLOUD_RANK;
  const top = matches.slice(0, jobs);
  for (let start = 0; start < top.length; start += size) {
    const batch = top.slice(start, start + size);
    const listing = batch
      .map((match, index) =>
        [
          // A short number, not our 32-character id: small models miscopy long ids.
          `id: ${index + 1}`,
          `title: ${match.job.title}`,
          `company: ${match.job.company}`,
          `skills found: ${[...match.matchedSkills, ...match.missingSkills].join(", ") || "none detected"}`,
          `description: ${match.job.excerpt}`,
        ].join("\n"),
      )
      .join("\n---\n");
    const { results } = await provider.completeJson(RANK_SYSTEM, `CANDIDATE:\n${profileSummary(profile)}\n\nJOBS:\n${listing}`, LlmFitListSchema);
    const fits = new Map<string, LlmFit>();
    for (const fit of results) {
      const match = batch[Number(fit.id) - 1];
      if (match) fits.set(match.job.id, { ...fit, id: match.job.id });
    }
    onBatch(fits, start + batch.length, top.length);
  }
}
