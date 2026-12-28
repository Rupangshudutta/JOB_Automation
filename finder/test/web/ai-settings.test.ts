// @vitest-environment happy-dom
/** AI settings: every provider is always in the one list, and a key never moves to another server. */
import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PRESETS } from "../../src/web/llm";

const html = readFileSync(`${process.cwd()}/src/web/index.html`, "utf8");
const input = (id: string) => document.getElementById(id) as HTMLInputElement;
const hidden = (id: string) => document.getElementById(id)!.hidden;
const mode = () => document.querySelector<HTMLInputElement>('input[name="ai-mode"]:checked')?.value;
const choices = () => [...document.querySelectorAll<HTMLOptionElement>("#ai-preset option")].filter((option) => !option.hidden).map((option) => option.value);
const set = (id: string, value: string) => {
  input(id).value = value;
  input(id).dispatchEvent(new Event("change", { bubbles: true }));
};
const use = (value: string) => {
  const radio = document.querySelector<HTMLInputElement>(`input[name="ai-mode"][value="${value}"]`)!;
  radio.checked = true;
  radio.dispatchEvent(new Event("change", { bubbles: true }));
};
const save = () => document.querySelector<HTMLButtonElement>('#ai-form button[value="save"]')!.click();
const saved = () => JSON.parse(localStorage.getItem("jobfinder.llm") ?? "null") as { mode: string; baseUrl: string; apiKey: string } | null;

let openedByAddress: unknown[] = [];

beforeAll(async () => {
  document.body.innerHTML = html.slice(html.indexOf("<body>") + 6, html.indexOf("</body>"));
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ turnstileSiteKey: null })));
  // What the first version of the site stored for LM Studio.
  localStorage.setItem("jobfinder.llm", JSON.stringify({ mode: "local", baseUrl: "http://localhost:1234/v1", model: "local-model", apiKey: "", remember: true }));
  history.replaceState(null, "", "/?ai"); // how the other pages open the AI settings
  await import("../../src/web/main");
  openedByAddress = [(document.getElementById("ai-dialog") as HTMLDialogElement).open, location.search];
});

beforeEach(() => {
  (document.getElementById("ai-dialog") as HTMLDialogElement).close("cancel");
  input("open-ai").click();
});

describe("AI settings", () => {
  it("opens from another page's link, once", () => {
    expect(openedByAddress).toEqual([true, ""]);
  });

  it("says in the header whether an AI is set up", () => {
    expect(document.getElementById("open-ai")!.className).toContain("ai-on");
  });

  it("opens settings saved by the first version with their provider picked", () => {
    expect(document.getElementById("ai-label")!.textContent).toContain("LM Studio");
    expect([mode(), input("ai-preset").value, input("ai-model").value]).toEqual(["local", "lmstudio", "local-model"]);
  });

  it("offers every provider whichever kind is chosen, No AI included", () => {
    const all = [...PRESETS.map((preset) => preset.id), ""].sort();
    expect(PRESETS.map((preset) => preset.id)).toEqual(expect.arrayContaining(["gemini", "openai", "openrouter", "groq", "claude", "llamacpp", "lmstudio", "ollama"]));
    for (const kind of ["none", "cloud", "local"]) {
      use(kind);
      expect(choices().sort()).toEqual(all);
    }
  });

  it("fills in and shows the right settings for each provider", () => {
    use("none");
    for (const preset of [...PRESETS, ...PRESETS.toReversed()]) {
      set("ai-preset", preset.id);
      expect([input("ai-preset").value, mode(), input("ai-base").value, input("ai-model").value]).toEqual([preset.id, preset.mode, preset.baseUrl, preset.model]);
      expect([hidden("ai-fields"), hidden("ai-local-help"), hidden("ai-cloud-note"), hidden("ai-gemini-help")]).toEqual([false, preset.mode !== "local", preset.mode !== "cloud", preset.id !== "gemini"]);
    }
  });

  it("starts each kind with Gemini or llamafile", () => {
    use("cloud");
    expect(input("ai-preset").value).toBe("gemini");
    use("local");
    expect(input("ai-preset").value).toBe("llamacpp");
  });

  it("never carries a key to another server, and says so when the address was typed", () => {
    set("ai-preset", "openai");
    input("ai-key").value = "openai-key";
    set("ai-base", "https://api.openai.com/v1/");
    expect(input("ai-key").value).toBe("openai-key"); // the same server
    set("ai-base", "https://api.openai.com.example.net/v1");
    expect([input("ai-key").value, input("ai-preset").value, mode()]).toEqual(["", "", "cloud"]);
    expect(document.getElementById("ai-status")!.textContent).toMatch(/key was removed/);
    save();
    expect(saved()).toMatchObject({ baseUrl: "http://localhost:1234/v1" }); // not saved without its key unnoticed
    set("ai-preset", "groq");
    input("ai-key").value = "groq-key";
    set("ai-preset", "gemini");
    expect(input("ai-key").value).toBe("");
  });

  it("lets Other be either kind, and keeps a key typed before the address", () => {
    set("ai-preset", "");
    expect(input("ai-base").value).toBe("");
    input("ai-key").value = "my-key";
    set("ai-base", "https://llm.example.com/v1");
    expect([mode(), input("ai-key").value]).toEqual(["cloud", "my-key"]);
    set("ai-base", "127.0.0.1:9000");
    expect([mode(), input("ai-preset").value, hidden("ai-local-help")]).toEqual(["local", "", false]);
  });

  it("keeps LM Studio picked when only its port is changed", () => {
    set("ai-preset", "lmstudio");
    set("ai-base", "http://127.0.0.1:4321/v1");
    expect([mode(), input("ai-preset").value]).toEqual(["local", "lmstudio"]);
  });

  it("saves Gemini with only a key", () => {
    set("ai-preset", "gemini");
    save();
    expect(document.getElementById("ai-status")!.textContent).toMatch(/Paste your API key/);
    input("ai-key").value = "test-key";
    input("ai-remember").checked = false;
    save();
    expect(saved()).toMatchObject({ mode: "cloud", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", apiKey: "" });
    expect(document.getElementById("ai-label")!.textContent).toContain("Google Gemini");
  });
});
