/** What an agent needs from an AI, whichever provider the person chose, and a budget so that no step can run away. */
import type { ZodType } from "zod";

/** The site's providers (web/llm.ts) fit this as they are, and so does a stand-in in a test. */
export interface Ai {
  /** True for a model on the person's own computer. */
  readonly local: boolean;
  /** How much one request can hold, or null for cloud models, whose limits are far above what we send. */
  contextTokens(): Promise<number | null>;
  completeJson<T>(system: string, user: string, schema: ZodType<T>): Promise<T>;
}

/** Rough, and on the safe side: names and symbols take more tokens than plain English. */
export const CHARS_PER_TOKEN = 3;
/** Room a thinking model may use before it answers. The providers ask for the same limit. */
export const THINKING_ROOM = 1024;

export const tokensIn = (text: string): number => Math.ceil(text.length / CHARS_PER_TOKEN);

/** The step has used the tokens it was given. What is done so far still counts. */
export class BudgetError extends Error {}

/** An AI that stops before it goes over a number of tokens. The count is an estimate, because not every provider reports one. */
export class Budgeted implements Ai {
  spent = 0;
  readonly local: boolean;

  constructor(private readonly ai: Ai, private readonly limit: number) {
    this.local = ai.local;
  }

  contextTokens(): Promise<number | null> {
    return this.ai.contextTokens();
  }

  async completeJson<T>(system: string, user: string, schema: ZodType<T>): Promise<T> {
    const question = tokensIn(system) + tokensIn(user);
    if (this.spent + question > this.limit) throw new BudgetError(`This step stopped at its limit of ${this.limit.toLocaleString("en")} AI tokens.`);
    this.spent += question;
    const answer = await this.ai.completeJson(system, user, schema);
    this.spent += tokensIn(JSON.stringify(answer));
    return answer;
  }
}
