/**
 * Claude, through Anthropic's own SDK. Its OpenAI-compatible address is only meant for trying models out,
 * and refuses some options the other providers need. The SDK loads only when a Claude key is used.
 *
 * dangerouslyAllowBrowser: the SDK's warning is about sites that ship their own key to every visitor.
 * Here the key is the visitor's, typed into their own browser, and goes nowhere but to Anthropic.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { LlmError, LlmProvider, type Message } from "./llm";

const TIMEOUT_MS = 90_000;
/** Claude's thinking counts towards this, so it is far above the few hundred tokens our answers need. */
const MAX_TOKENS = 8_000;

const STOPPED: Record<string, string> = {
  refusal: "Claude declined to answer this request.",
  max_tokens: "Claude ran out of room before it finished its answer. Try again, or pick another Claude model.",
  model_context_window_exceeded: "The text is too long for this Claude model.",
};

export class ClaudeProvider extends LlmProvider {
  private async call<T>(work: (client: Anthropic, signal: AbortSignal | undefined) => Promise<T>): Promise<T> {
    if (!this.settings.apiKey.trim()) throw new LlmError("Paste your Anthropic API key first.");
    const sdk = await import("@anthropic-ai/sdk");
    const client = new sdk.default({ apiKey: this.settings.apiKey.trim(), baseURL: this.baseUrl, dangerouslyAllowBrowser: true, timeout: TIMEOUT_MS, maxRetries: 1 });
    try {
      return await work(client, this.options.signal);
    } catch (error) {
      if (error instanceof LlmError) throw error;
      if (error instanceof sdk.APIUserAbortError) throw new LlmError("Stopped.");
      if (error instanceof sdk.AuthenticationError || error instanceof sdk.PermissionDeniedError) {
        throw new LlmError("Anthropic refused the API key. Copy it again from the Claude Console and check that nothing is missing.");
      }
      if (error instanceof sdk.RateLimitError) throw new LlmError("Anthropic says you have reached a usage limit for now. Wait a minute and try again, or check your plan's limits.");
      if (error instanceof sdk.NotFoundError) throw new LlmError(`Anthropic does not know the model "${this.model}". Press Test connection to see the ones you can use.`);
      if (error instanceof sdk.APIConnectionTimeoutError) throw new LlmError(`Claude did not answer within ${TIMEOUT_MS / 1000} seconds.`);
      if (error instanceof sdk.APIConnectionError) throw new LlmError("Could not reach Anthropic. Check your internet connection.");
      if (error instanceof sdk.APIError) throw new LlmError(`Anthropic answered ${error.status ?? "with an error"}: ${error.message.slice(0, 200)}`);
      throw error;
    }
  }

  async listModels(): Promise<{ ids: string[]; context: number | null }> {
    const page = await this.call((client, signal) => client.models.list({ limit: 100 }, { signal }));
    return { ids: page.data.map((model) => model.id), context: null };
  }

  async chat(messages: Message[]): Promise<string> {
    const system = messages.filter((message) => message.role === "system").map((message) => message.content).join("\n\n");
    const turns = messages.flatMap((message) => (message.role === "system" ? [] : [{ role: message.role, content: message.content }]));
    const model = await this.resolveModel();
    const reply = await this.call((client, signal) =>
      client.messages.create({ model, max_tokens: MAX_TOKENS, output_config: { effort: "low" }, ...(system ? { system } : {}), messages: turns }, { signal }),
    );
    this.options.onTokens?.(reply.usage.input_tokens + reply.usage.output_tokens);
    if (reply.stop_reason !== "end_turn") throw new LlmError(STOPPED[reply.stop_reason ?? ""] ?? "Claude stopped before it finished its answer. Try again.");
    const text = reply.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("").trim();
    if (!text) throw new LlmError("Claude sent an empty answer. Try again.");
    return text;
  }
}
