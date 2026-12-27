/**
 * The browser's LLM client. OpenAiCompatibleProvider covers most choices the visitor can make:
 *   - their own cloud key (Google Gemini, OpenAI, any OpenAI-compatible provider), and
 *   - their own local model (llamafile, llama.cpp, Ollama, LM Studio) on this computer.
 * They differ only by base URL. Claude has its own API: see claude.ts. `createProvider` in
 * provider.ts picks the right one. Calls go straight from this browser to the model:
 * our server never sees the key, and only this browser can reach their localhost.
 */
import type { ZodType } from "zod";
import { tokensIn } from "../agents/ai";

export type LlmMode = "none" | "cloud" | "local";

export interface LlmSettings {
  mode: LlmMode;
  baseUrl: string;
  /** Empty means "ask the server which model it has" (see resolveModel). */
  model: string;
  apiKey: string;
  /** Keep the API key on this device. The other settings are always kept. */
  remember: boolean;
}

export interface Preset {
  id: string;
  label: string;
  mode: Exclude<LlmMode, "none">;
  baseUrl: string;
  model: string;
}

/** The first preset of each mode is the one a visitor gets when they pick that mode. */
export const PRESETS: Preset[] = [
  { id: "gemini", label: "Google Gemini (AI Studio key)", mode: "cloud", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3.8-flash" },
  { id: "openai", label: "OpenAI", mode: "cloud", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { id: "claude", label: "Claude (Anthropic key)", mode: "cloud", baseUrl: "https://api.anthropic.com", model: "claude-opus-5-6" },
  { id: "openrouter", label: "OpenRouter", mode: "cloud", baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
  { id: "groq", label: "Groq", mode: "cloud", baseUrl: "https://api.groq.com/openai/v1", model: "llama-3.1-8b-instant" },
  { id: "llamacpp", label: "llamafile or llama.cpp server", mode: "local", baseUrl: "http://127.0.0.1:8080/v1", model: "" },
  { id: "lmstudio", label: "LM Studio", mode: "local", baseUrl: "http://127.0.0.1:1234/v1", model: "" },
  { id: "ollama", label: "Ollama", mode: "local", baseUrl: "http://localhost:11434/v1", model: "llama3.1:8b" },
];

const CLAUDE_HOST = "api.anthropic.com";
const GEMINI_HOST = "generativelanguage.googleapis.com";
function isAt(host: string, baseUrl: string): boolean {
  try {
    return new URL(baseUrl).hostname === host;
  } catch {
    return false;
  }
}
export const isClaude = (baseUrl: string): boolean => isAt(CLAUDE_HOST, baseUrl);

export const defaultPreset = (mode: Exclude<LlmMode, "none">): Preset => PRESETS.find((preset) => preset.mode === mode)!;
const presetAddress = (baseUrl: string): string => baseUrl.trim().replace(/\/+$/, "").replace("//localhost:", "//127.0.0.1:");
/** The first version of the site wrote local addresses with "localhost", so both spellings match. */
export const presetFor = (baseUrl: string): Preset | null => PRESETS.find((preset) => presetAddress(preset.baseUrl) === presetAddress(baseUrl)) ?? null;

// ── settings storage ─────────────────────────────────────────────────────────

const SETTINGS_KEY = "jobfinder.llm";
const SESSION_API_KEY = "jobfinder.llm.key";
export const DEFAULT_SETTINGS: LlmSettings = { mode: "none", baseUrl: "", model: "", apiKey: "", remember: false };

/**
 * Provider, address and model stay in localStorage. The API key stays there only when the visitor
 * ticks "remember"; otherwise it lives in sessionStorage: it survives a refresh and goes with the tab.
 */
export function loadSettings(): LlmSettings {
  try {
    // Before this split, everything sat in one of the two stores under SETTINGS_KEY.
    const raw = localStorage.getItem(SETTINGS_KEY) ?? sessionStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const stored = { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<LlmSettings>) };
    return { ...stored, apiKey: stored.apiKey || (sessionStorage.getItem(SESSION_API_KEY) ?? "") };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: LlmSettings): void {
  clearSettings();
  localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...settings, apiKey: settings.remember ? settings.apiKey : "" }));
  if (!settings.remember && settings.apiKey) sessionStorage.setItem(SESSION_API_KEY, settings.apiKey);
}

export function clearSettings(): void {
  localStorage.removeItem(SETTINGS_KEY);
  sessionStorage.removeItem(SETTINGS_KEY);
  sessionStorage.removeItem(SESSION_API_KEY);
}

// ── addresses ────────────────────────────────────────────────────────────────

const isLoopbackHost = (host: string): boolean => host === "localhost" || host.endsWith(".localhost") || host === "[::1]" || /^127(\.\d+){3}$/.test(host);

export function isLoopback(baseUrl: string): boolean {
  try {
    return isLoopbackHost(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

/**
 * Turns what people paste ("127.0.0.1:8080", ".../v1/chat/completions") into a base URL.
 * Throws a plain sentence when it cannot be one. Never returns a relative address: the browser
 * would resolve that against this site and fetch our own page instead of a model.
 */
export function normalizeBaseUrl(raw: string): string {
  let text = raw.trim();
  if (!text) throw new LlmError("Choose a provider first, or fill in the base URL.");
  if (text.startsWith("/")) throw new LlmError(`"${text}" is not a web address.`);
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `${/^(localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(text) ? "http" : "https"}://${text}`;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new LlmError(`"${raw.trim()}" is not a web address.`);
  }
  // A server that says it listens on 0.0.0.0 is reached at 127.0.0.1 from the same computer.
  if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopbackHost(url.hostname))) {
    throw new LlmError("The base URL must start with https://. Only a model on this computer (127.0.0.1 or localhost) can use http://.");
  }
  let path = url.pathname.replace(/\/+$/, "").replace(/\/(chat\/completions|models)$/, "");
  if (!path && isLoopbackHost(url.hostname)) path = "/v1";
  if (url.hostname === CLAUDE_HOST) path = ""; // Anthropic's SDK adds /v1 itself
  return `${url.origin}${path}`;
}

/** Google lists its models as "models/gemini-..." but its examples call them without the prefix. */
export const cleanModelId = (id: string): string => id.replace(/^models\//, "");

// ── errors ───────────────────────────────────────────────────────────────────

export class LlmError extends Error {}

interface ProviderFailure {
  message: string;
  type: string;
  needed?: number;
  available?: number;
}

/** Providers wrap errors differently: {error:{message}}, {error:"text"}, or (Google) a list of one. */
function readFailure(text: string): ProviderFailure {
  try {
    let data = JSON.parse(text) as unknown;
    if (Array.isArray(data)) data = data[0];
    const error = (data as { error?: unknown } | null)?.error;
    if (typeof error === "string") return { message: error, type: "" };
    const fields = (error ?? {}) as { message?: unknown; type?: unknown; status?: unknown; n_prompt_tokens?: unknown; n_ctx?: unknown };
    return {
      message: typeof fields.message === "string" ? fields.message : "",
      type: String(fields.type ?? fields.status ?? ""),
      ...(typeof fields.n_prompt_tokens === "number" ? { needed: fields.n_prompt_tokens } : {}),
      ...(typeof fields.n_ctx === "number" ? { available: fields.n_ctx } : {}),
    };
  } catch {
    return { message: "", type: "" };
  }
}

const looksLikeHtml = (text: string): boolean => /^\s*<(!doctype|html|head|body)/i.test(text);
const HTML_REPLY = "That address answered with a web page, not an AI model. Check the base URL, or pick your provider from the list.";
const MORE_ROOM = "Start the server with more room, for example -c 8192 -np 1 for llamafile or llama.cpp, or raise the context length in LM Studio or Ollama.";

const isBadKey = (status: number, failure: ProviderFailure): boolean => status === 401 || status === 403 || (status === 400 && /api.?key/i.test(failure.message));
const isTooLong = (failure: ProviderFailure): boolean => failure.type === "exceed_context_size_error" || /context (size|length|window)|maximum context|too many tokens/i.test(failure.message);

function explain(status: number, text: string, local: boolean): LlmError {
  if (looksLikeHtml(text)) return new LlmError(HTML_REPLY);
  const failure = readFailure(text);
  if (isBadKey(status, failure)) {
    return new LlmError(local ? "Your local server wants an API key, or refused this one. Use the key you started it with." : "The provider refused the API key. Copy it again from your provider and check that nothing is missing.");
  }
  if (isTooLong(failure)) {
    const sizes = failure.needed && failure.available ? ` (${failure.needed} tokens needed, ${failure.available} available)` : "";
    return new LlmError(`The text is too long for this model${sizes}. ${local ? MORE_ROOM : "Choose a model with a larger context."}`);
  }
  if (status === 503 && /loading/i.test(failure.message)) return new LlmError("Your model is still loading. Wait until its window says it is listening, then try again.");
  if (status === 429) return new LlmError("The provider says you have reached a usage limit for now. Wait a minute and try again, or check your plan's limits.");
  return new LlmError(`The ${local ? "local server" : "provider"} answered ${status}${failure.message ? `: ${failure.message.slice(0, 200)}` : "."}`);
}

/** True when the visitor (or the browser's settings) has blocked this site from reaching this computer. */
export async function loopbackBlocked(): Promise<boolean> {
  try {
    return (await navigator.permissions.query({ name: "loopback-network" as PermissionName })).state === "denied";
  } catch {
    return false; // Browsers without this permission do not know the name.
  }
}

/** Chrome's Local Network Access asks requests to say they target this computer. Older browsers may not know the value. */
export function loopbackOption(url: string): RequestInit {
  const option = { targetAddressSpace: "loopback" } as RequestInit;
  try {
    new Request(url, option);
    return option;
  } catch {
    return {};
  }
}

// ── replies ──────────────────────────────────────────────────────────────────

/** Drops a thinking model's working. Some servers leave it in the answer, sometimes without the opening tag. */
export function stripThinking(content: string): string {
  const end = content.lastIndexOf("</think>");
  if (end >= 0) return content.slice(end + "</think>".length).trim();
  return /^\s*<think>/.test(content) ? "" : content.trim();
}

/** The JSON object in a reply, with any code fence or sentence around it removed. */
export function jsonPart(content: string): string {
  const start = content.indexOf("{");
  const end = content.lastIndexOf("}");
  return start >= 0 && end > start ? content.slice(start, end + 1) : content;
}

interface Reply {
  content: string;
  thinking: string;
  /** "length" means the model ran out of room before it finished. */
  finish: string | null;
  /** As the provider counted them, or null when it does not say. */
  tokens: number | null;
}

interface ReplyChunk {
  error?: unknown;
  usage?: { total_tokens?: number } | null;
  choices?: { message?: Partial<ReplyMessage>; delta?: Partial<ReplyMessage>; finish_reason?: string | null }[];
}
interface ReplyMessage {
  content: string | null;
  reasoning_content: string | null;
  reasoning: string | null;
}

function addChunk(reply: Reply, chunk: ReplyChunk): void {
  const choice = chunk.choices?.[0];
  const part = choice?.delta ?? choice?.message;
  reply.content += part?.content ?? "";
  reply.thinking += part?.reasoning_content ?? part?.reasoning ?? "";
  if (choice?.finish_reason) reply.finish = choice.finish_reason;
  reply.tokens = chunk.usage?.total_tokens ?? reply.tokens;
}

const wordCount = (text: string): number => text.split(/\s+/).filter(Boolean).length;

/** Reads a server-sent-events reply. Streaming keeps a slow answer alive and lets the page show progress. */
async function readStream(body: ReadableStream<Uint8Array>, reply: Reply, local: boolean, onChunk: () => void): Promise<void> {
  const reader = body.pipeThrough(new TextDecoderStream() as unknown as ReadableWritablePair<string, Uint8Array>).getReader();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    buffer += value ?? "";
    const lines = buffer.split("\n");
    buffer = done ? "" : lines.pop()!;
    for (const line of lines) {
      const data = /^data:\s*(.*)$/.exec(line.trim())?.[1];
      if (!data || data === "[DONE]") continue;
      const chunk = JSON.parse(data) as ReplyChunk;
      if (chunk.error) throw explain(500, data, local);
      addChunk(reply, chunk);
    }
    onChunk();
    if (done) return;
  }
}

// ── the client ───────────────────────────────────────────────────────────────

export interface CheckStep {
  name: string;
  ok: boolean;
  detail: string;
}

export interface Message {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ClientOptions {
  /** Aborts the running request, for a Stop button. */
  signal?: AbortSignal;
  /** Called while a slow model works, with a short text such as "thinking, 120 words so far". */
  onProgress?: (text: string) => void;
  /** Called after each answer with the tokens it took: the provider's own count, or an estimate when it gives none. */
  onTokens?: (tokens: number) => void;
}

/** How long a model may stay silent, and how long one answer may take in all. */
interface Patience {
  silentMs: number;
  totalMs: number;
}
const CLOUD_PATIENCE: Patience = { silentMs: 90_000, totalMs: 5 * 60_000 };
/** A small model on a laptop's processor can need minutes for one answer. */
const LOCAL_PATIENCE: Patience = { silentMs: 15 * 60_000, totalMs: 15 * 60_000 };
const LIST_PATIENCE: Patience = { silentMs: 15_000, totalMs: 15_000 };
/** Waits before asking a busy cloud provider (503) again. */
const BUSY_WAITS_MS = [1_000, 3_000];

const inWords = (ms: number): string => (ms >= 120_000 ? `${ms / 60_000} minutes` : `${ms / 1000} seconds`);

/** Gives up on a request that has gone silent. Every sign of life starts the silence again. */
class Watch {
  private readonly controller = new AbortController();
  private readonly total: ReturnType<typeof setTimeout>;
  private silence: ReturnType<typeof setTimeout> | undefined;
  readonly signal = this.controller.signal;
  /** Why it gave up, or null while it has not. */
  gaveUp: string | null = null;

  constructor(private readonly patience: Patience) {
    this.total = setTimeout(() => this.giveUp(`The model did not finish within ${inWords(patience.totalMs)}.`), patience.totalMs);
    this.heard();
  }
  heard(): void {
    clearTimeout(this.silence);
    if (!this.gaveUp) this.silence = setTimeout(() => this.giveUp(`The model did not answer within ${inWords(this.patience.silentMs)}.`), this.patience.silentMs);
  }
  stop(): void {
    clearTimeout(this.total);
    clearTimeout(this.silence);
  }
  private giveUp(why: string): void {
    this.gaveUp = why;
    this.stop();
    this.controller.abort();
  }
}

/** What we assume a local server can hold when it does not say (llama.cpp's smallest automatic size). */
const ASSUMED_LOCAL_CONTEXT = 4096;
/** Thinking models can think for thousands of words. llama.cpp honours this cap; other servers ignore it. */
export const THINKING_TOKENS = 1024;

/** What every provider can do. Subclasses say how to list models and how to ask one question. */
export abstract class LlmProvider {
  readonly local: boolean;
  protected readonly baseUrl: string;
  protected model: string;

  /** Throws an LlmError when the base URL cannot be used, so nothing is ever sent to a wrong address. */
  constructor(
    protected readonly settings: LlmSettings,
    protected readonly options: ClientOptions = {},
  ) {
    this.baseUrl = normalizeBaseUrl(settings.baseUrl);
    this.local = isLoopback(this.baseUrl);
    this.model = cleanModelId(settings.model.trim());
  }

  /** The models this key or server offers, and how much text one request can hold when the server says so. */
  abstract listModels(): Promise<{ ids: string[]; context: number | null }>;
  abstract chat(messages: Message[], options?: { json?: boolean; thinkingTokens?: number }): Promise<string>;

  /** The model to call: the visitor's choice, or the server's own when they left it empty. */
  async resolveModel(): Promise<string> {
    if (!this.model) this.model = pickModel((await this.listModels()).ids, true) ?? "";
    if (!this.model) throw new LlmError("The server did not name a model. Type the model name in AI settings.");
    return this.model;
  }

  /** Tokens one request can hold, or null for cloud models, whose limits are far above what we send. */
  async contextTokens(): Promise<number | null> {
    if (!this.local) return null;
    return (await this.listModels()).context ?? ASSUMED_LOCAL_CONTEXT;
  }

  /** Ask for JSON, validate it, and on a bad reply ask once more with the error (same pattern as Nana's client). */
  async completeJson<T>(system: string, user: string, schema: ZodType<T>, thinkingTokens?: number): Promise<T> {
    const messages: Message[] = [
      { role: "system", content: `${system}\nReply with only one JSON object.` },
      { role: "user", content: user },
    ];
    let lastError = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      const content = await this.chat(messages, { json: true, ...(thinkingTokens === undefined ? {} : { thinkingTokens }) });
      let parsed: unknown;
      try {
        parsed = JSON.parse(jsonPart(content));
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

  /**
   * Reachable, plain chat, JSON: the same three checks as Nana's `llm-check`. Each step is reported as it
   * ends, because a local model can take minutes. Returns the model it used and the ones on offer.
   */
  async testConnection(onStep: (step: CheckStep) => void): Promise<{ model: string; models: string[] }> {
    let models: string[] = [];
    const run = async (name: string, check: () => Promise<string>): Promise<boolean> => {
      try {
        onStep({ name, ok: true, detail: await check() });
        return true;
      } catch (error) {
        onStep({ name, ok: false, detail: (error as Error).message });
        return false;
      }
    };

    const reached = await run(this.local ? "Server" : "API key", async () => {
      const { ids, context } = await this.listModels();
      models = ids;
      const asked = this.model;
      if (ids.length && !ids.includes(asked)) this.model = pickModel(ids, this.local) ?? asked;
      const missing = asked && ids.length && !ids.includes(asked);
      const using = `Using ${await this.resolveModel()}${missing ? (asked === this.model ? ", which is not in this provider's list" : `, because ${asked} is not on offer here`) : ""}.`;
      const room = context === null ? "" : ` Room for ${context.toLocaleString("en")} tokens per request${context < 8000 ? `, which is tight for a long resume. ${MORE_ROOM}` : "."}`;
      return using + room;
    });
    if (!reached) return { model: this.model, models };

    const chatted = await run("Plain chat", async () => {
      const started = performance.now();
      const reply = await this.chat([{ role: "user", content: "Reply with the single word: ready" }], { thinkingTokens: 64 });
      return `Replied "${reply.slice(0, 40)}" in ${((performance.now() - started) / 1000).toFixed(1)} seconds.`;
    });
    if (!chatted) return { model: this.model, models };

    await run("JSON output", async () => {
      const { z } = await import("zod");
      await this.completeJson("You are a test endpoint.", 'Return {"ok": true, "word": "finder"}.', z.object({ ok: z.literal(true), word: z.string() }), 64);
      return "The model can return structured answers.";
    });
    return { model: this.model, models };
  }
}

export class OpenAiCompatibleProvider extends LlmProvider {
  private models: { ids: string[]; context: number | null } | null = null;
  private readonly gemini = isAt(GEMINI_HOST, this.baseUrl);

  private async request(path: string, init: RequestInit, watch: Watch): Promise<Response> {
    const headers: Record<string, string> = {};
    if (init.body) headers["Content-Type"] = "application/json";
    if (this.settings.apiKey) headers.Authorization = `Bearer ${this.settings.apiKey.trim()}`;
    const url = `${this.baseUrl}${path}`;
    const signal = this.options.signal ? AbortSignal.any([watch.signal, this.options.signal]) : watch.signal;
    watch.heard();
    try {
      const response = await fetch(url, { ...init, ...(this.local ? loopbackOption(url) : {}), headers, signal });
      watch.heard();
      return response;
    } catch (error) {
      throw await this.connectionError(error as Error, watch);
    }
  }

  private async connectionError(error: Error, watch: Watch): Promise<LlmError> {
    if (error instanceof LlmError) return error;
    if (this.options.signal?.aborted) return new LlmError("Stopped.");
    if (watch.gaveUp) return new LlmError(watch.gaveUp);
    if (!this.local) return new LlmError("Could not reach the provider. Check the base URL and your internet connection. Some providers refuse calls from a browser.");
    if (await loopbackBlocked()) return new LlmError("Your browser is blocking this site from reaching this computer. Click the icon left of the site's address, allow local network (or loopback) access, and reload.");
    return new LlmError(
      `Nothing answered at ${this.baseUrl}. Check that the model is running on this same computer, that the port matches the one its window shows, that it allows other sites (CORS), and that you chose Allow when the browser asked.`,
    );
  }

  /** What to try when a cloud model is silent or busy. Names a model only from the visitor's own Gemini list. */
  private async anotherModel(): Promise<string> {
    const ids = this.gemini ? await this.listModels().then((list) => list.ids, () => []) : [];
    const other = [GEMINI_FALLBACK, ...flashModels(ids)].find((id) => ids.includes(id) && id !== this.model);
    return other ? ` Your key and address are fine. In AI settings, set Model to ${other} and test again.` : " Try again in a few minutes, or choose another model in AI settings.";
  }

  async listModels(): Promise<{ ids: string[]; context: number | null }> {
    if (this.models) return this.models;
    const watch = new Watch(LIST_PATIENCE);
    try {
      const response = await this.request("/models", { method: "GET" }, watch);
      const text = await response.text();
      if (!response.ok) throw explain(response.status, text, this.local);
      let data: { data?: { id?: unknown; meta?: { n_ctx?: unknown } | null }[] };
      try {
        data = JSON.parse(text) as typeof data;
      } catch {
        throw new LlmError(looksLikeHtml(text) ? HTML_REPLY : "That address did not answer like an AI model. Check the base URL.");
      }
      const entries = Array.isArray(data?.data) ? data.data : [];
      const ids = entries.flatMap((entry) => (typeof entry.id === "string" ? [cleanModelId(entry.id)] : [])).filter((id) => this.local || canChat(id));
      const context = entries[0]?.meta?.n_ctx;
      this.models = { ids, context: typeof context === "number" && context > 0 ? context : null };
      return this.models;
    } catch (error) {
      throw await this.connectionError(error as Error, watch);
    } finally {
      watch.stop();
    }
  }

  async chat(messages: Message[], options: { json?: boolean; thinkingTokens?: number } = {}): Promise<string> {
    const thinking = options.thinkingTokens ?? THINKING_TOKENS;
    // What every server takes. Google calls temperature deprecated for Gemini 3 and later.
    const basic = { model: await this.resolveModel(), messages, ...(this.gemini ? {} : { temperature: 0 }), ...(this.local ? { stream: true } : {}) };
    const extras = {
      ...(options.json ? { response_format: { type: "json_object" } } : {}),
      // llama.cpp has used both names for its thinking limit.
      ...(this.local ? { reasoning_budget_tokens: thinking, thinking_budget_tokens: thinking } : { stream: true }),
      // Our questions are short. Gemini thinks at "medium" unless told, which is slower and costs more.
      ...(this.gemini ? { reasoning_effort: "low" } : {}),
    };
    const watch = new Watch(this.local ? LOCAL_PATIENCE : CLOUD_PATIENCE);
    const reply: Reply = { content: "", thinking: "", finish: null, tokens: null };
    let answering = false;
    try {
      let response = await this.ask({ ...basic, ...extras }, watch);
      if (!response.ok) {
        let text = await response.text();
        const failure = readFailure(text);
        // Some servers reject an extra; ask again without them and rely on the prompt.
        if (response.status === 400 && !isBadKey(400, failure) && !isTooLong(failure)) {
          response = await this.ask(basic, watch);
          if (!response.ok) text = await response.text();
        }
        if (response.status === 503 && !this.local) throw new LlmError(`The provider is too busy to answer right now.${await this.anotherModel()}`);
        if (!response.ok) throw explain(response.status, text, this.local);
      }
      answering = true;
      await this.readReply(response, watch, reply);
      return this.answer(reply);
    } catch (error) {
      const failure = await this.connectionError(error as Error, watch);
      throw watch.gaveUp && !this.local ? new LlmError(`${failure.message}${await this.anotherModel()}`) : failure;
    } finally {
      watch.stop();
      // An answer that broke off, or was stopped, was used up too.
      if (answering) this.options.onTokens?.(reply.tokens ?? tokensIn(messages.map((message) => message.content).join("\n") + reply.thinking + reply.content));
    }
  }

  /** One question. A busy cloud provider is asked again after a short wait. */
  private async ask(body: object, watch: Watch): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      const response = await this.request("/chat/completions", { method: "POST", body: JSON.stringify(body) }, watch);
      const wait = BUSY_WAITS_MS[attempt];
      if (this.local || response.status !== 503 || wait === undefined) return response;
      this.options.onProgress?.("the provider is busy, asking again");
      await new Promise((resolve) => setTimeout(resolve, wait)); // a Stop in the meantime ends the next request at once
    }
  }

  private async readReply(response: Response, watch: Watch, reply: Reply): Promise<void> {
    try {
      if (response.body && response.headers.get("Content-Type")?.includes("text/event-stream")) {
        await readStream(response.body, reply, this.local, () => {
          watch.heard();
          const answer = stripThinking(reply.content);
          const working = reply.thinking || reply.content;
          if (working) this.options.onProgress?.(answer ? `writing the answer, ${wordCount(answer)} words so far` : `thinking, ${wordCount(working)} words so far`);
        });
      } else {
        const text = await response.text();
        if (looksLikeHtml(text)) throw new LlmError(HTML_REPLY);
        addChunk(reply, JSON.parse(text) as ReplyChunk);
      }
    } catch (error) {
      if (error instanceof SyntaxError) throw new LlmError("The model's reply could not be read. Check the base URL.");
      throw error;
    }
  }

  private answer(reply: Reply): string {
    const content = stripThinking(reply.content);
    if (reply.finish === "length") throw new LlmError(`The model ran out of room ${content ? "before it finished its answer" : "while it was still thinking"}. ${this.local ? MORE_ROOM : "Try another model."}`);
    if (!content) throw new LlmError(reply.thinking || reply.content ? "The model only sent its thinking, with no answer. Try again, or use a model without thinking." : "The model sent an empty answer. Try again, or choose another model.");
    return content;
  }
}

/** Leaves out models that cannot answer a chat (Google's list mixes in image, speech and embedding models). */
function canChat(id: string): boolean {
  return !/embed|imagen?|veo|lyria|\btts\b|audio|\blive\b|whisper|dall-e|moderation|robotics|computer-use|\baqa\b/i.test(id);
}

/** The Flash model Google names as the alternative while 3.8 Flash is often overloaded (Dec 2026). */
const GEMINI_FALLBACK = "gemini-3.6-flash";

/** The stable Gemini Flash models, newest first. */
const flashModels = (ids: readonly string[]): string[] => ids.filter((id) => /^gemini-[\d.]+-flash$/.test(id)).sort((a, b) => b.localeCompare(a, "en", { numeric: true }));

/** The newest stable Gemini Flash if there is one, else the first model if any will do. */
function pickModel(ids: readonly string[], anyWillDo: boolean): string | undefined {
  return flashModels(ids)[0] ?? (anyWillDo ? ids[0] : undefined);
}
