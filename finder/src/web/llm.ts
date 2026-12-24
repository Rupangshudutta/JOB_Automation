/**
 * The browser's LLM client. One class covers both choices the visitor can make:
 *   - their own cloud key (any OpenAI-compatible provider), and
 *   - their own local model (Ollama, LM Studio, llama.cpp) on localhost.
 * They differ only by base URL. Calls go straight from this browser to the model:
 * our server never sees the key, and only this browser can reach their localhost.
 */
import type { ZodType } from "zod";

export type LlmMode = "none" | "cloud" | "local";

export interface LlmSettings {
  mode: LlmMode;
  baseUrl: string;
  model: string;
  apiKey: string;
  remember: boolean;
}

export const PRESETS: { label: string; mode: Exclude<LlmMode, "none">; baseUrl: string; model: string }[] = [
  { label: "Ollama (local)", mode: "local", baseUrl: "http://localhost:11434/v1", model: "llama3.1:8b" },
  { label: "LM Studio (local)", mode: "local", baseUrl: "http://localhost:1234/v1", model: "local-model" },
  { label: "llama.cpp server (local)", mode: "local", baseUrl: "http://localhost:8080/v1", model: "local-model" },
  { label: "OpenAI", mode: "cloud", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { label: "OpenRouter", mode: "cloud", baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
  { label: "Groq", mode: "cloud", baseUrl: "https://api.groq.com/openai/v1", model: "llama-3.1-8b-instant" },
];

const STORAGE_KEY = "jobfinder.llm";
export const DEFAULT_SETTINGS: LlmSettings = { mode: "none", baseUrl: "", model: "", apiKey: "", remember: false };

/** The key lives in sessionStorage (gone when the tab closes) unless the visitor ticks "remember on this device". */
export function loadSettings(): LlmSettings {
  const raw = localStorage.getItem(STORAGE_KEY) ?? sessionStorage.getItem(STORAGE_KEY);
  if (!raw) return { ...DEFAULT_SETTINGS };
  try {
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<LlmSettings>) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: LlmSettings): void {
  localStorage.removeItem(STORAGE_KEY);
  sessionStorage.removeItem(STORAGE_KEY);
  (settings.remember ? localStorage : sessionStorage).setItem(STORAGE_KEY, JSON.stringify(settings));
}

export function isLoopback(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".localhost");
  } catch {
    return false;
  }
}

export interface CheckStep {
  name: string;
  ok: boolean;
  detail: string;
}

const CODE_FENCE = /^```(?:json)?\s*|\s*```$/gi;

export class LlmError extends Error {}

export class OpenAiCompatibleProvider {
  constructor(private readonly settings: LlmSettings) {}

  private url(path: string): string {
    return `${this.settings.baseUrl.replace(/\/+$/, "")}${path}`;
  }

  private async request(path: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.settings.apiKey) headers.Authorization = `Bearer ${this.settings.apiKey}`;
    // Chrome's Local Network Access: an https page may call http://localhost only when the
    // request says it targets the loopback address space and the user allows it.
    const extra = isLoopback(this.settings.baseUrl) ? { targetAddressSpace: "loopback" } : {};
    try {
      return await fetch(this.url(path), { ...init, ...extra, headers, signal: AbortSignal.timeout(timeoutMs) } as RequestInit);
    } catch (error) {
      if ((error as Error).name === "TimeoutError") throw new LlmError(`The model did not answer within ${Math.round(timeoutMs / 1000)} seconds.`);
      throw new LlmError(
        isLoopback(this.settings.baseUrl)
          ? "Could not reach your local model. Check that it is running, that it allows this site's origin (CORS), and that you allowed local network access when the browser asked."
          : "Could not reach the provider. Check the base URL, your internet connection, and that this provider accepts calls from a browser.",
      );
    }
  }

  async chat(messages: { role: "system" | "user" | "assistant"; content: string }[], json: boolean, timeoutMs = 90_000): Promise<string> {
    const body: Record<string, unknown> = { model: this.settings.model, temperature: 0, messages };
    if (json) body.response_format = { type: "json_object" };
    let response = await this.request("/chat/completions", { method: "POST", body: JSON.stringify(body) }, timeoutMs);
    if (json && response.status === 400) {
      // Some local servers reject response_format; ask again without it and rely on the prompt.
      delete body.response_format;
      response = await this.request("/chat/completions", { method: "POST", body: JSON.stringify(body) }, timeoutMs);
    }
    if (response.status === 401 || response.status === 403) throw new LlmError("The provider refused the API key.");
    if (!response.ok) throw new LlmError(`The provider answered ${response.status}.`);
    const data = (await response.json()) as { choices?: { message?: { content?: string } }[] };
    return (data.choices?.[0]?.message?.content ?? "").trim();
  }

  /** Ask for JSON, validate it, and on a bad reply ask once more with the error (same pattern as Nana's client). */
  async completeJson<T>(system: string, user: string, schema: ZodType<T>): Promise<T> {
    const messages: { role: "system" | "user" | "assistant"; content: string }[] = [
      { role: "system", content: `${system}\nReply with only one JSON object.` },
      { role: "user", content: user },
    ];
    let lastError = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      const content = await this.chat(messages, true);
      let parsed: unknown;
      try {
        parsed = JSON.parse(content.replace(CODE_FENCE, ""));
      } catch {
        lastError = "not valid JSON";
        messages.push({ role: "assistant", content }, { role: "user", content: "That was not valid JSON. Reply again with only the JSON object." });
        continue;
      }
      const result = schema.safeParse(parsed);
      if (result.success) return result.data;
      lastError = result.error.issues[0]?.message ?? "wrong shape";
      messages.push({ role: "assistant", content }, { role: "user", content: `That JSON was not valid (${lastError}). Reply again with only the corrected JSON object.` });
    }
    throw new LlmError(`The model returned unusable JSON twice (${lastError}).`);
  }

  /** The same three checks as Nana's `llm-check`: reachable, plain chat, JSON. */
  async testConnection(): Promise<CheckStep[]> {
    const steps: CheckStep[] = [];
    try {
      const response = await this.request("/models", { method: "GET" }, 15_000);
      if (response.ok) {
        const data = (await response.json()) as { data?: { id: string }[] };
        const ids = (data.data ?? []).map((model) => model.id).slice(0, 8);
        const found = ids.includes(this.settings.model);
        steps.push({ name: "Server reachable", ok: true, detail: ids.length ? `Models: ${ids.join(", ")}${found ? "" : ". Your model name is not in this list; check the spelling."}` : "Reachable." });
      } else {
        steps.push({ name: "Server reachable", ok: response.status !== 401, detail: `/models answered ${response.status}; trying chat anyway.` });
      }
    } catch (error) {
      steps.push({ name: "Server reachable", ok: false, detail: (error as Error).message });
      return steps;
    }
    try {
      const started = performance.now();
      const reply = await this.chat([{ role: "user", content: "Reply with the single word: ready" }], false, 60_000);
      steps.push({ name: "Plain chat", ok: reply.length > 0, detail: `${((performance.now() - started) / 1000).toFixed(1)} s, replied "${reply.slice(0, 40)}"` });
    } catch (error) {
      steps.push({ name: "Plain chat", ok: false, detail: (error as Error).message });
      return steps;
    }
    try {
      const { z } = await import("zod");
      const result = await this.completeJson("You are a test endpoint.", 'Return {"ok": true, "word": "finder"}.', z.object({ ok: z.literal(true), word: z.string() }));
      steps.push({ name: "JSON output", ok: result.ok, detail: "The model can return structured answers." });
    } catch (error) {
      steps.push({ name: "JSON output", ok: false, detail: (error as Error).message });
    }
    return steps;
  }
}
