import { ClaudeProvider } from "./claude";
import { isClaude, normalizeBaseUrl, OpenAiCompatibleProvider, type ClientOptions, type LlmProvider, type LlmSettings } from "./llm";

/** The client for these settings: Claude's own API at Anthropic's address, the OpenAI protocol everywhere else. */
export function createProvider(settings: LlmSettings, options: ClientOptions = {}): LlmProvider {
  return isClaude(normalizeBaseUrl(settings.baseUrl)) ? new ClaudeProvider(settings, options) : new OpenAiCompatibleProvider(settings, options);
}
