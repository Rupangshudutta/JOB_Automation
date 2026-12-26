/**
 * The tools an AI may call while it works on one job. All of them only read, or check a draft. None sends,
 * saves or submits anything.
 *
 * A model that can call tools gets `toolSpecs()` and asks for what it needs. For a small local model, our own code
 * calls the same tools first and puts the results in the prompt. Both therefore work from the same facts and checks.
 */
import { z } from "zod";
import { SearchIndex } from "./bm25";
import { buildContent, TailorDraftSchema } from "./draft";
import { toFactLines, type FactLine, type PastAnswer } from "./evidence";
import type { FactStore } from "./facts";
import { JOB_PARTS, jobParts, type Job, type JobKeyword } from "./job";
import { addWording, scoreResume } from "./score";
import { checkDraft } from "./truth";

/** One step of an agent may look things up this often. After that it has to answer with what it has. */
export const MAX_TOOL_CALLS = 6;
const MAX_HITS = 5;
/** As long as the longest posting the site stores. */
const MAX_POSTING_CHARS = 6000;

export interface ToolContext {
  facts: FactStore;
  answers: readonly PastAnswer[];
  job: Job;
  keywords: readonly JobKeyword[];
}

/** Returned by `ask_person`. The agent stops here, and the job waits until the person has answered. */
export interface PersonQuestion {
  question: string;
  why: string;
}

export type ToolResult = { ok: true; value: unknown } | { ok: false; error: string } | { ok: true; ask: PersonQuestion };

interface Tool<Args extends z.ZodType> {
  description: string;
  args: Args;
  run(args: z.infer<Args>, box: ToolBox): unknown;
}
const tool = <Args extends z.ZodType>(definition: Tool<Args>): Tool<Args> => definition;
const query = z.string().trim().min(2).max(300);

const TOOLS = {
  search_resume: tool({
    description: "Find the lines of this person's resume and confirmed skills that fit a skill, a topic or a question. Returns the best lines with their ids.",
    args: z.object({ query }),
    run: (args, box) => box.resume.search(args.query, MAX_HITS).map(({ doc }) => ({ id: doc.id, kind: doc.kind, text: doc.text })),
  }),
  search_answers: tool({
    description: "Find answers this person gave to earlier application questions.",
    args: z.object({ query }),
    run: (args, box) => box.pastAnswers.search(args.query, MAX_HITS).map(({ doc }) => ({ question: doc.question, answer: doc.answer })),
  }),
  read_job: tool({
    description: "Read the job posting: all of it, or only its requirements, duties, or other (company, benefits and the rest).",
    args: z.object({ part: z.enum(["all", ...JOB_PARTS]).default("all") }),
    run: (args, box) => (args.part === "all" ? box.context.job.description : jobParts(box.context.job.description)[args.part]).slice(0, MAX_POSTING_CHARS) || "The posting has no such part. Try another part.",
  }),
  check_draft: tool({
    description: "Check a resume draft for anything the resume does not support: changed numbers, new skills or tools, missing jobs. Returns the problems to fix.",
    args: z.object({ draft: TailorDraftSchema }),
    run: (args, box) => ({ problems: checkDraft(args.draft, box.context.facts, { posting: box.context.job.description }) }),
  }),
  score_resume: tool({
    description: "Score a resume draft against this job from 0 to 100. Returns the score, the job's keywords it still misses, and the skills it lists but does not show in use.",
    args: z.object({ draft: TailorDraftSchema }),
    run: (args, { context: { facts, job, keywords } }) => {
      const problems = checkDraft(args.draft, facts, { posting: job.description });
      if (problems.length) return { score: 0, problems }; // an invented skill must never look like a better draft
      const { score, missing, onlyListed } = scoreResume(addWording(buildContent(args.draft, facts), facts, keywords, job.title), facts, keywords, job.title);
      return { score, missing, onlyListed };
    },
  }),
  ask_person: tool({
    description: "Ask the person one short question when the resume and earlier answers do not hold what you need. Use it only when nothing else has the answer.",
    args: z.object({ question: z.string().trim().min(5).max(300), why: z.string().trim().max(200).default("") }),
    run: (args) => args,
  }),
};
export type ToolName = keyof typeof TOOLS;

export interface ToolSpec {
  name: ToolName;
  description: string;
  /** JSON Schema of the arguments, which every provider's tool calling understands. */
  parameters: Record<string, unknown>;
}

export function toolSpecs(names: readonly ToolName[]): ToolSpec[] {
  return names.map((name) => {
    const { $schema: _, ...parameters } = z.toJSONSchema(TOOLS[name].args, { io: "input" });
    return { name, description: TOOLS[name].description, parameters };
  });
}

/** The tools for one step of one agent, with the facts they read and the calls that are left. */
export class ToolBox {
  readonly resume: SearchIndex<FactLine>;
  readonly pastAnswers: SearchIndex<PastAnswer>;
  private calls = 0;

  constructor(readonly context: ToolContext, private readonly allowed: readonly ToolName[], private readonly maxCalls = MAX_TOOL_CALLS) {
    this.resume = new SearchIndex(toFactLines(context.facts));
    this.pastAnswers = new SearchIndex(context.answers);
  }

  get callsLeft(): number {
    return this.maxCalls - this.calls;
  }

  /** Runs a call the AI asked for. A wrong name or wrong arguments come back as a sentence it can act on, never as a crash. */
  call(name: string, args: unknown): ToolResult {
    if (this.callsLeft <= 0) return { ok: false, error: "No tool calls are left for this step. Answer now with what you have." };
    this.calls += 1;
    const known = this.allowed.find((item) => item === name);
    if (!known) return { ok: false, error: `There is no tool called ${name.slice(0, 40)}. You can use: ${this.allowed.join(", ")}.` };
    const definition = TOOLS[known] as Tool<z.ZodType>;
    const parsed = definition.args.safeParse(args);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return { ok: false, error: `Wrong arguments for ${known}: ${issue?.path.join(".") || "the object"}: ${issue?.message ?? "not valid"}` };
    }
    const value = definition.run(parsed.data, this);
    return known === "ask_person" ? { ok: true, ask: value as PersonQuestion } : { ok: true, value };
  }
}
