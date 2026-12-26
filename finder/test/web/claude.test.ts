// @vitest-environment happy-dom
/** Claude through Anthropic's SDK, against faked replies: the right address, header and plain error messages. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ClaudeProvider } from "../../src/web/claude";
import { normalizeBaseUrl, OpenAiCompatibleProvider, PRESETS, type CheckStep, type LlmSettings } from "../../src/web/llm";
import { createProvider } from "../../src/web/provider";

const preset = PRESETS.find((item) => item.id === "claude")!;
const settings = (part: Partial<LlmSettings> = {}): LlmSettings => ({ mode: "cloud", baseUrl: preset.baseUrl, model: preset.model, apiKey: "made-up-key", remember: false, ...part });

let sent: { url: string; headers: Headers; body: Record<string, unknown> | null }[] = [];
function serve(reply: (url: string) => Response): void {
  vi.stubGlobal("fetch", async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    sent.push({ url, headers: new Headers(init.headers), body: init.body ? JSON.parse(String(init.body)) : null });
    return reply(url);
  });
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "x-should-retry": "false" } });
const says = (text: string, stop_reason = "end_turn") =>
  json({ id: "msg_1", type: "message", role: "assistant", model: preset.model, content: [{ type: "thinking", thinking: "", signature: "s" }, ...(text ? [{ type: "text", text }] : [])], stop_reason, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } });
const fails = (status: number, message: string) => json({ type: "error", error: { type: "error", message } }, status);

beforeEach(() => (sent = []));
afterEach(() => vi.unstubAllGlobals());

describe("Claude", () => {
  it("is used at Anthropic's address, and only there", () => {
    expect(createProvider(settings())).toBeInstanceOf(ClaudeProvider);
    for (const baseUrl of ["https://api.openai.com/v1", "https://api.anthropic.com.example.net", "http://127.0.0.1:8080/v1"]) {
      expect(createProvider(settings({ baseUrl }))).toBeInstanceOf(OpenAiCompatibleProvider);
    }
    expect(normalizeBaseUrl("https://api.anthropic.com/v1/")).toBe(preset.baseUrl);
  });

  it("sends the key as Anthropic expects, straight from the browser, and reads a checked JSON answer", async () => {
    serve(() => says('```json\n{"ok": true}\n```'));
    const onTokens = vi.fn();
    expect(await new ClaudeProvider(settings(), { onTokens }).completeJson("Be brief.", "Go", z.object({ ok: z.boolean() }))).toEqual({ ok: true });
    expect(onTokens).toHaveBeenCalledExactlyOnceWith(15);
    const [request] = sent;
    expect(request!.url).toBe("https://api.anthropic.com/v1/messages");
    expect(request!.headers.get("authorization")).toBe("Bearer made-up-key");
    expect(request!.headers.get("anthropic-dangerous-direct-browser-access")).toBe("true");
    expect(request!.body).toMatchObject({ model: "claude-opus-5-6", messages: [{ role: "user", content: "Go" }] });
    expect(request!.body!.system).toContain("Be brief.");
    expect(request!.body).not.toHaveProperty("temperature"); // Claude's current models refuse it
  });

  it.each([
    [401, "refused the API key"], [404, "does not know the model"], [429, "usage limit"], [400, "credit balance"],
  ])("explains a %i in plain words", async (status, words) => {
    serve(() => fails(status, "Your credit balance is too low"));
    await expect(new ClaudeProvider(settings()).chat([{ role: "user", content: "hi" }])).rejects.toThrow(words);
  });

  it.each([["refusal", "declined"], ["max_tokens", "ran out of room"], ["end_turn", "empty answer"]])("does not take a %s for an answer", async (reason, words) => {
    serve(() => says(reason === "end_turn" ? "" : "half an ans", reason));
    await expect(new ClaudeProvider(settings()).chat([{ role: "user", content: "hi" }])).rejects.toThrow(words);
  });

  it("asks for a key before calling anything", async () => {
    serve(() => says("ready"));
    await expect(new ClaudeProvider(settings({ apiKey: " " })).chat([{ role: "user", content: "hi" }])).rejects.toThrow("Paste your Anthropic API key");
    expect(sent).toEqual([]);
  });

  it("passes the same connection test as the other providers", async () => {
    serve((url) => (url.includes("/v1/models") ? json({ data: [{ id: "claude-opus-5-6", type: "model", display_name: "x", created_at: "" }], has_more: false, first_id: null, last_id: null }) : says('{"ok": true, "word": "finder"}')));
    const steps: CheckStep[] = [];
    expect((await new ClaudeProvider(settings()).testConnection((step) => steps.push(step))).models).toEqual(["claude-opus-5-6"]);
    expect(steps.map((step) => [step.name, step.ok])).toEqual([["API key", true], ["Plain chat", true], ["JSON output", true]]);
  });
});
