// @vitest-environment happy-dom
/** The AI client against faked replies: addresses, provider quirks, thinking models, and plain error messages. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { profileWithLlm, resumeCharsFor, rerankWithLlm, withoutContacts } from "../../src/web/ai";
import { clearSettings, defaultPreset, loadSettings, normalizeBaseUrl, OpenAiCompatibleProvider, PRESETS, saveSettings, stripThinking, type CheckStep, type LlmSettings } from "../../src/web/llm";
import type { JobMatch } from "../../src/core/types";

interface Sent {
  url: string;
  key: string | null;
  body: { model: string; stream?: boolean; temperature?: number; reasoning_effort?: string; response_format?: unknown } | null;
}
let sent: Sent[] = [];
/** Answers every request with whatever `reply` returns. */
function serve(reply: (request: Sent) => Response): void {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const request: Sent = { url, key: new Headers(init.headers).get("Authorization"), body: init.body ? JSON.parse(String(init.body)) : null };
    sent.push(request);
    return reply(request);
  });
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const says = (content: string, extra: object = {}) => json({ choices: [{ message: { content, ...extra }, finish_reason: "stop" }] });
const stream = (...chunks: object[]) => new Response(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });

const settings = (part: Partial<LlmSettings>): LlmSettings => ({ mode: "cloud", baseUrl: "", model: "", apiKey: "", remember: false, ...part });
const gemini = (part: Partial<LlmSettings> = {}) => new OpenAiCompatibleProvider(settings({ ...defaultPreset("cloud"), apiKey: "test-key", ...part }));
const local = (part: Partial<LlmSettings> = {}) => new OpenAiCompatibleProvider(settings({ ...defaultPreset("local"), mode: "local", ...part }));
async function check(provider: OpenAiCompatibleProvider): Promise<CheckStep[]> {
  const steps: CheckStep[] = [];
  await provider.testConnection((step) => steps.push(step));
  return steps;
}

beforeEach(() => {
  sent = [];
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe("base URL", () => {
  it.each([
    ["127.0.0.1:8080", "http://127.0.0.1:8080/v1"],
    ["http://0.0.0.0:8080/", "http://127.0.0.1:8080/v1"],
    ["http://localhost:1234/v1/chat/completions", "http://localhost:1234/v1"],
    ["api.openai.com/v1/", "https://api.openai.com/v1"],
    ["https://generativelanguage.googleapis.com/v1beta/openai/", "https://generativelanguage.googleapis.com/v1beta/openai"],
  ])("reads %s", (typed, expected) => expect(normalizeBaseUrl(typed)).toBe(expected));

  it.each(["", "   ", "/models", "http://example.com/v1", "javascript:alert(1)"])("refuses %j before anything is sent", (typed) => {
    serve(() => json({}));
    expect(() => new OpenAiCompatibleProvider(settings({ baseUrl: typed }))).toThrow();
    expect(sent).toEqual([]);
  });

  it("keeps every preset unchanged", () => {
    for (const preset of PRESETS) expect(normalizeBaseUrl(preset.baseUrl)).toBe(preset.baseUrl);
  });
});

describe("Google Gemini with only a key", () => {
  const list = (...ids: string[]) => json({ data: ids.map((id) => ({ id })) });

  it("passes the test and drops the models/ prefix", async () => {
    serve(({ body }) => (body ? says('```json\n{"ok": true, "word": "finder"}\n```') : list("models/gemini-embedding-001", "models/gemini-3.8-flash", "models/gemini-3-pro-image")));
    const provider = gemini();
    const steps: CheckStep[] = [];
    const result = await provider.testConnection((step) => steps.push(step));
    expect(steps.map((step) => step.ok)).toEqual([true, true, true]);
    expect(result).toEqual({ model: "gemini-3.8-flash", models: ["gemini-3.8-flash"] });
    expect(sent[0]).toMatchObject({ url: "https://generativelanguage.googleapis.com/v1beta/openai/models", key: "Bearer test-key" });
    expect(sent[1]!.body).toMatchObject({ stream: true, reasoning_effort: "low" });
    expect(sent[1]!.body).not.toHaveProperty("temperature"); // deprecated for Gemini 3 and later
  });

  it("moves to the newest Flash model on offer when the preset's model is gone", async () => {
    serve(({ body }) => (body ? says('{"ok": true, "word": "finder"}') : list("models/gemini-9.10-flash", "models/gemini-9.9-flash", "models/gemini-9.9-pro")));
    expect((await check(gemini()))[0]!.detail).toContain("Using gemini-9.10-flash, because gemini-3.8-flash is not on offer here");
  });

  it("names a bad key, which Google reports as a 400 inside a list", async () => {
    serve(() => json([{ error: { code: 400, message: "Please pass a valid API key", status: "INVALID_ARGUMENT" } }], 400));
    const steps = await check(gemini());
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ ok: false, detail: expect.stringContaining("refused the API key") });
    await expect(gemini().chat([{ role: "user", content: "hi" }], { json: true })).rejects.toThrow("refused the API key");
    expect(sent).toHaveLength(2); // a bad key is not retried
  });

  it("explains a web page where an API should be", async () => {
    serve(() => new Response("<!doctype html><html></html>", { headers: { "Content-Type": "text/html" } }));
    expect((await check(gemini({ baseUrl: "https://example.com" })))[0]!.detail).toContain("web page, not an AI model");
  });

  it("takes email addresses and phone numbers out of the resume it sends", async () => {
    expect(withoutContacts("Asha | asha.x@mail.example | +91 98765 43210, (022) 4012-3456 78")).toBe("Asha | [email] | [phone], [phone]");
    const work = "Acme 2019 - 2021 2021 - 2023, 1200 users, Apex";
    expect(withoutContacts(work)).toBe(work);
    serve(() => says('{"headline": null, "targetRoles": [], "skills": [], "totalYears": null, "seniority": null, "homeCountry": null}'));
    await profileWithLlm(gemini(), "Asha\nasha.x@mail.example\nApex");
    expect(JSON.stringify(sent[0]!.body)).toContain("Apex");
    expect(JSON.stringify(sent[0]!.body)).not.toContain("mail.example");
  });

  it("explains a usage limit", async () => {
    serve(() => json([{ error: { code: 429, message: "Quota exceeded" } }], 429));
    await expect(gemini().chat([{ role: "user", content: "hi" }])).rejects.toThrow("usage limit");
  });
});

describe("a cloud model that is slow, silent or busy", () => {
  const hi = [{ role: "user" as const, content: "hi" }];
  const flash = (...ids: string[]) => json({ data: ids.map((id) => ({ id: `models/${id}` })) });
  const chats = () => sent.filter((request) => request.body);
  /** Lists `models`, then answers a chat with `reply`, which gets the request's abort signal. */
  function serveSlowly(models: Response, reply: (signal: AbortSignal) => Promise<Response>): void {
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      sent.push({ url, key: null, body: init.body ? JSON.parse(String(init.body)) : null });
      return init.body ? reply(init.signal!) : Promise.resolve(models.clone());
    });
  }
  const neverAnswers = (signal: AbortSignal) => new Promise<Response>((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  /** A stream that says one word every `gapMs`, and stops saying anything after the last one when `ends` is false. */
  const speaks = (words: string[], gapMs: number, ends = true) => async (signal: AbortSignal) =>
    new Response(new ReadableStream({
      async start(controller) {
        signal.addEventListener("abort", () => controller.error(signal.reason));
        for (const [index, word] of words.entries()) {
          await new Promise((resolve) => setTimeout(resolve, gapMs));
          const last = ends && index === words.length - 1;
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: word }, ...(last ? { finish_reason: "stop" } : {}) }] })}\n\n`));
        }
        if (ends) controller.close();
      },
    }), { headers: { "Content-Type": "text/event-stream" } });

  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("gives up on a silent Gemini after 90 seconds and names another model from your list", async () => {
    serveSlowly(flash("gemini-3.8-flash", "gemini-3.7-flash", "gemini-3.6-flash"), neverAnswers);
    const steps = check(gemini());
    await vi.advanceTimersByTimeAsync(90_000);
    expect(await steps).toEqual([
      { name: "API key", ok: true, detail: "Using gemini-3.8-flash." },
      { name: "Plain chat", ok: false, detail: "The model did not answer within 90 seconds. Your key and address are fine. In AI settings, set Model to gemini-3.6-flash and test again." },
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ["gemini-3.6-flash", ["gemini-3.8-flash", "gemini-3.6-flash"], "set Model to gemini-3.8-flash"],
    ["gemini-3.8-flash", ["gemini-3.8-flash"], "choose another model"],
  ])("never suggests a model that is silent or not on offer (using %s)", async (model, offered, hint) => {
    serveSlowly(flash(...offered), neverAnswers);
    const failed = expect(gemini({ model }).chat(hi)).rejects.toThrow(hint);
    await vi.advanceTimersByTimeAsync(90_000);
    await failed;
  });

  it("does not guess a model for other providers", async () => {
    serveSlowly(json({}), neverAnswers);
    const failed = expect(new OpenAiCompatibleProvider(settings({ ...PRESETS.find((preset) => preset.id === "openai")!, apiKey: "test-key" })).chat(hi)).rejects.toThrow("within 90 seconds. Try again in a few minutes, or choose another model");
    await vi.advanceTimersByTimeAsync(90_000);
    await failed;
    expect(chats()[0]!.body).toMatchObject({ temperature: 0, stream: true });
    expect(chats()[0]!.body).not.toHaveProperty("reasoning_effort");
  });

  it("lets an answer that keeps coming take longer than 90 seconds", async () => {
    serveSlowly(flash("gemini-3.8-flash"), speaks(["still ", "writing ", "it"], 60_000));
    const reply = gemini().chat(hi);
    await vi.advanceTimersByTimeAsync(180_000);
    expect(await reply).toBe("still writing it");
  });

  it("notices an answer that starts and then goes silent, or never ends", async () => {
    serveSlowly(flash("gemini-3.8-flash"), speaks(["half"], 1_000, false));
    const silent = expect(gemini().chat(hi)).rejects.toThrow("did not answer within 90 seconds");
    await vi.advanceTimersByTimeAsync(91_000);
    await silent;
    serveSlowly(flash("gemini-3.8-flash"), speaks(Array.from({ length: 20 }, () => "more "), 60_000));
    const endless = expect(gemini().chat(hi)).rejects.toThrow("did not finish within 5 minutes");
    await vi.advanceTimersByTimeAsync(300_000);
    await endless;
  });

  it("asks a busy provider three times, then says so", async () => {
    let busy = 2;
    const overloaded = () => json([{ error: { code: 503, message: "The model is overloaded.", status: "UNAVAILABLE" } }], 503);
    serveSlowly(flash("gemini-3.8-flash", "gemini-3.6-flash"), async () => (busy-- > 0 ? overloaded() : says("ready")));
    const reply = gemini().chat(hi);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await reply).toBe("ready");
    busy = 9;
    sent = [];
    const failed = expect(gemini().chat(hi)).rejects.toThrow("too busy to answer right now. Your key and address are fine. In AI settings, set Model to gemini-3.6-flash");
    await vi.advanceTimersByTimeAsync(4_000);
    await failed;
    expect(chats()).toHaveLength(3);
  });

  it("asks once more in the plainest way when a provider refuses an option", async () => {
    serve(({ body }) => (body!.stream ? json({ error: { message: "Unknown option" } }, 400) : says("ready")));
    expect(await gemini().chat(hi, { json: true })).toBe("ready");
    expect(chats().at(-1)!.body).toEqual({ model: "gemini-3.8-flash", messages: hi });
  });

  it("stops at once, also while it waits for a busy provider", async () => {
    for (const reply of [neverAnswers, async (signal: AbortSignal) => { signal.throwIfAborted(); return json({}, 503); }]) {
      serveSlowly(flash("gemini-3.8-flash"), reply);
      const stop = new AbortController();
      const failed = expect(new OpenAiCompatibleProvider(settings({ ...defaultPreset("cloud"), apiKey: "test-key" }), { signal: stop.signal }).chat(hi)).rejects.toThrow("Stopped.");
      await vi.advanceTimersByTimeAsync(500);
      stop.abort();
      await vi.advanceTimersByTimeAsync(1_000);
      await failed;
    }
  });
});

describe("a model on this computer", () => {
  const models = (context?: number) => json({ data: [{ id: "qwen3-4b-thinking.gguf", ...(context ? { meta: { n_ctx: context } } : {}) }] });

  it("finds the model by itself and streams the answer without the thinking", async () => {
    serve(({ body }) => (body ? stream({ choices: [{ delta: { reasoning_content: "Let me think." } }] }, { choices: [{ delta: { content: "rea" } }] }, { choices: [{ delta: { content: "dy" }, finish_reason: "stop" }] }) : models()));
    const progress: string[] = [];
    const provider = new OpenAiCompatibleProvider(settings({ mode: "local", baseUrl: "127.0.0.1:8080" }), { onProgress: (text) => progress.push(text) });
    expect(await provider.chat([{ role: "user", content: "hi" }])).toBe("ready");
    expect(sent[1]!.body).toMatchObject({ model: "qwen3-4b-thinking.gguf", stream: true });
    expect(progress.at(-1)).toContain("writing the answer");
  });

  it.each([
    ["<think>hm {\"a\": 0}</think>\n{\"a\": 1}", '{"a": 1}'],
    ["hm, no opening tag</think>{\"a\": 1}", '{"a": 1}'],
    ["<think>cut off", ""],
    ["plain", "plain"],
  ])("strips thinking from %j", (raw, clean) => expect(stripThinking(raw)).toBe(clean));

  it("asks again without response_format when the server rejects it", async () => {
    serve(({ body }) => (!body ? models() : body.response_format ? json({ error: "'response_format.type' must be 'json_schema' or 'text'" }, 400) : says('Here it is: {"a": 1}')));
    expect(await local().completeJson("s", "u", z.object({ a: z.number() }))).toEqual({ a: 1 });
    expect(sent.filter((request) => request.body)).toHaveLength(2);
  });

  it("says what to do when the text does not fit, without retrying", async () => {
    serve(({ body }) => (body ? json({ error: { code: 400, message: "request exceeds the available context size", type: "exceed_context_size_error", n_prompt_tokens: 6200, n_ctx: 4096 } }, 400) : models(4096)));
    await expect(local().chat([{ role: "user", content: "long" }])).rejects.toThrow(/6200 tokens needed, 4096 available.*-c 8192/);
    expect(sent.filter((request) => request.body)).toHaveLength(1);
  });

  it("says when it ran out of room while thinking, is loading, or wants a key", async () => {
    serve(({ body }) => (body ? stream({ choices: [{ delta: { reasoning_content: "hm" }, finish_reason: "length" }] }) : models()));
    await expect(local().chat([{ role: "user", content: "x" }])).rejects.toThrow("while it was still thinking");
    serve(() => json({ error: { message: "Loading model", type: "unavailable_error" } }, 503));
    await expect(local().listModels()).rejects.toThrow("still loading");
    serve(() => json({ error: { message: "Invalid API Key" } }, 401));
    await expect(local().listModels()).rejects.toThrow("wants an API key");
  });

  it("cuts the resume to the room the server reports", async () => {
    serve(() => models(4096));
    expect(await local().contextTokens()).toBe(4096);
    expect(await gemini().contextTokens()).toBeNull();
    expect(resumeCharsFor(4096)).toBeLessThan(resumeCharsFor(8192));
    expect(resumeCharsFor(8192)).toBe(resumeCharsFor(null));
  });

  it("re-ranks 10 jobs in two batches and maps the short ids back", async () => {
    serve(({ body }) => (body ? says('{"results": [{"id": 1, "score": 90.4, "reasons": [], "missing": []}, {"id": "9", "score": 10, "reasons": [], "missing": []}]}') : models()));
    const matches = Array.from({ length: 14 }, (_, index) => ({ matchedSkills: [], missingSkills: [], job: { id: `job-${index}`, title: "t", company: "c", excerpt: "e" } }) as unknown as JobMatch);
    const got: [string, number][] = [];
    await rerankWithLlm(local(), { headline: null, targetRoles: [], skills: [], totalYears: null, seniority: null, homeCountry: null }, matches, (fits) => fits.forEach((fit, id) => got.push([id, fit.score])));
    expect(got).toEqual([["job-0", 90], ["job-5", 90]]); // id 9 was never offered, so it is ignored
  });
});

describe("AI settings", () => {
  const mine = settings({ ...defaultPreset("cloud"), apiKey: "test-key" });

  it("keeps the key for this tab only, unless asked to remember it", () => {
    saveSettings(mine);
    expect(loadSettings().apiKey).toBe("test-key");
    expect(JSON.stringify({ ...localStorage })).not.toContain("test-key");
    sessionStorage.clear(); // the tab was closed
    expect(loadSettings()).toMatchObject({ mode: "cloud", baseUrl: mine.baseUrl, apiKey: "" });
    saveSettings({ ...mine, remember: true });
    sessionStorage.clear();
    expect(loadSettings().apiKey).toBe("test-key");
    saveSettings({ ...mine, remember: false });
    expect(JSON.stringify({ ...localStorage })).not.toContain("test-key");
    clearSettings();
    expect(loadSettings()).toMatchObject({ mode: "none", apiKey: "" });
  });

  it("still reads settings saved by the first version of the site", () => {
    sessionStorage.setItem("jobfinder.llm", JSON.stringify(mine));
    expect(loadSettings()).toMatchObject({ mode: "cloud", apiKey: "test-key" });
  });
});

describe("counting tokens", () => {
  const spent = async (reply: () => Response, options: { provider?: "local" } = {}): Promise<number[]> => {
    const counted: number[] = [];
    serve(reply);
    const base = options.provider === "local" ? settings({ ...defaultPreset("local"), mode: "local", model: "m" }) : settings({ ...defaultPreset("cloud"), apiKey: "test-key" });
    const provider = new OpenAiCompatibleProvider(base, { onTokens: (tokens) => counted.push(tokens) });
    await provider.completeJson("s".repeat(270), "u".repeat(30), z.object({ ok: z.boolean() })).catch(() => undefined);
    return counted;
  };

  it("uses the provider's own count, also when it comes last in a stream", async () => {
    expect(await spent(() => stream({ choices: [{ delta: { content: '{"ok": true}' }, finish_reason: "stop" }] }, { choices: [], usage: { total_tokens: 321 } }), { provider: "local" })).toEqual([321]);
  });

  it("estimates when there is none, thinking and second tries included", async () => {
    const [first, second] = await spent(() => says("no json", { reasoning_content: "t".repeat(600) }));
    expect(first).toBeGreaterThan(300); // 300 letters asked + 600 of thinking, at 3 letters a token
    expect(second).toBeGreaterThan(first!);
  });

  it("counts nothing for a question the provider refused", async () => {
    expect(await spent(() => json({ error: { message: "quota" } }, 429))).toEqual([]);
  });
});
