/** Signing in to Nana, and keeping every person's data apart, against a real local D1. */
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getPlatformProxy } from "wrangler";
import type { Env } from "../src/worker/env";
import { handleApi } from "../src/worker/index";
import { forgetGoogleKeys } from "../src/worker/nana/google";
import { PERSONAL_TABLES } from "../src/worker/nana/person";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SITE = "https://finder.test";
const CLIENT = "123-test.apps.googleusercontent.com";
const NOW = Date.UTC(2026, 11, 26, 12);
const DAY = 86_400_000;

let proxy: Awaited<ReturnType<typeof getPlatformProxy<Env>>>;
let env: Env;
let google: CryptoKeyPair;
let stranger: CryptoKeyPair;
let keyRequests = 0;

const RSA = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) };
const base64Url = (data: string | ArrayBuffer): string => Buffer.from(data as string).toString("base64url");

/** A token as Google makes it, with anything overridden. */
async function token(claims: Record<string, unknown> = {}, options: { key?: CryptoKeyPair; kid?: string; alg?: string } = {}): Promise<string> {
  const head = base64Url(JSON.stringify({ alg: options.alg ?? "RS256", kid: options.kid ?? "k1", typ: "JWT" }));
  const body = base64Url(JSON.stringify({
    iss: "https://accounts.google.com", aud: CLIENT, sub: "1001", email: "asha@example.com", email_verified: true, name: "Asha Rao", exp: NOW / 1000 + 3600, ...claims,
  }));
  const signature = await crypto.subtle.sign(RSA.name, (options.key ?? google).privateKey, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${base64Url(signature)}`;
}

interface Call {
  method?: string;
  cookie?: string;
  body?: unknown;
  origin?: string | null;
  now?: number;
  site?: string;
  env?: Partial<Env>;
}
async function call(path: string, { method = "GET", cookie, body, origin, now = NOW, site = SITE, env: overrides = {} }: Call = {}) {
  const headers = new Headers(cookie ? { Cookie: `other=1; ${cookie}` } : {});
  if (origin !== null) headers.set("Origin", origin ?? site);
  const response = await handleApi(new Request(`${site}/api/nana${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), { ...env, ...overrides }, now);
  const setCookie = response.headers.get("Set-Cookie");
  return { status: response.status, data: (await response.json()) as Record<string, any>, setCookie, cookie: setCookie?.split(";")[0] ?? "" };
}
const signIn = async (claims: Record<string, unknown> = {}, more: Call = {}) => call("/session", { method: "POST", body: { credential: await token(claims) }, ...more });
const ASHA = { sub: "1001", email: "asha@example.com", name: "Asha Rao" };
const MEERA = { sub: "2002", email: "meera@example.com", name: "Meera Iyer" };
const rows = async (table: string): Promise<number> => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;

beforeAll(async () => {
  mkdirSync(`${ROOT}dist/web`, { recursive: true });
  proxy = await getPlatformProxy<Env>({ configPath: `${ROOT}wrangler.jsonc`, persist: false });
  env = { ...proxy.env, SEARCH_LIMITER: undefined, NANA_LIMITER: undefined, NANA: "on", GOOGLE_CLIENT_ID: CLIENT } as Env;
  google = (await crypto.subtle.generateKey(RSA, true, ["sign", "verify"])) as CryptoKeyPair;
  stranger = (await crypto.subtle.generateKey(RSA, true, ["sign", "verify"])) as CryptoKeyPair;
});
beforeEach(async () => {
  forgetGoogleKeys();
  keyRequests = 0;
  const publicKey = (await crypto.subtle.exportKey("jwk", google.publicKey)) as JsonWebKey;
  vi.stubGlobal("fetch", async (url: string) => {
    expect(url).toBe("https://www.googleapis.com/oauth2/v3/certs");
    keyRequests += 1;
    return new Response(JSON.stringify({ keys: [{ ...publicKey, kid: "k1", alg: "RS256", use: "sig" }] }), { headers: { "Cache-Control": "public, max-age=3600" } });
  });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await env.DB.batch([env.DB.prepare("DELETE FROM sessions"), env.DB.prepare("DELETE FROM users")]);
});
afterAll(async () => proxy?.dispose());

describe("signing in with Google", () => {
  it("opens a session in a cookie that scripts and other sites cannot use", async () => {
    const result = await signIn();
    expect(result).toMatchObject({ status: 200, data: { email: "asha@example.com", name: "Asha Rao" } });
    expect(result.setCookie).toMatch(/^__Host-nana=[a-f0-9]{64}; Path=\/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax$/);
    expect(await call("/me", { cookie: result.cookie })).toMatchObject({ status: 200, data: { email: "asha@example.com" } });
  });

  it("stores only a hash of the cookie", async () => {
    const { cookie } = await signIn();
    const stored = await env.DB.prepare("SELECT token_hash FROM sessions").first<{ token_hash: string }>();
    expect(stored!.token_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(cookie).not.toContain(stored!.token_hash);
  });

  it("keeps one person per Google account, even after their email address changes", async () => {
    await signIn();
    const again = await signIn({ email: "asha.rao@example.com" });
    expect(await rows("users")).toBe(1);
    expect(await call("/me", { cookie: again.cookie })).toMatchObject({ data: { email: "asha.rao@example.com" } });
  });

  it("asks Google for its keys once, not on every sign-in", async () => {
    await signIn(ASHA);
    await signIn(MEERA);
    expect(keyRequests).toBe(1);
  });

  it.each([
    ["signed by someone else", {}, () => ({ key: stranger })],
    ["with a key Google does not have", {}, () => ({ kid: "k9" })],
    ["that picks its own algorithm", {}, () => ({ alg: "none" })],
    ["made for another site", { aud: "other.apps.googleusercontent.com" }, () => ({})],
    ["from another issuer", { iss: "https://evil.example" }, () => ({})],
    ["that has ended", { exp: NOW / 1000 - 3600 }, () => ({})],
    ["without a confirmed email address", { email_verified: false }, () => ({})],
  ])("refuses a token %s", async (_name, claims, options) => {
    const result = await call("/session", { method: "POST", body: { credential: await token(claims, options()) } });
    expect(result.status).toBe(401);
    expect(result.setCookie).toBeNull();
    expect(await rows("users")).toBe(0);
  });

  it("refuses a token whose contents were changed after signing", async () => {
    const [head, , signature] = (await token()).split(".");
    const [, other] = (await token(MEERA, { key: stranger })).split(".");
    expect((await call("/session", { method: "POST", body: { credential: `${head}.${other}.${signature}` } })).status).toBe(401);
  });

  it.each([{}, { credential: "x" }, { credential: "not.a.token.at.all.really" }, "text", null])("answers nonsense with a sentence: %j", async (body) => {
    expect(await call("/session", { method: "POST", body })).toMatchObject({ status: 401, data: { error: expect.any(String) } });
  });

  it("says so when Google cannot be reached", async () => {
    vi.stubGlobal("fetch", async () => new Response("no", { status: 503 }));
    expect(await signIn()).toMatchObject({ status: 401, data: { error: expect.stringContaining("could not be reached") } });
  });
});

describe("a session", () => {
  it("ends on sign-out, and only in that browser", async () => {
    const laptop = await signIn();
    const phone = await signIn();
    expect((await call("/session", { method: "DELETE", cookie: laptop.cookie })).setCookie).toContain("Max-Age=0");
    expect((await call("/me", { cookie: laptop.cookie })).status).toBe(401);
    expect((await call("/me", { cookie: phone.cookie })).status).toBe(200);
  });

  it("ends after 30 days without a visit, and lasts while it is used", async () => {
    const { cookie } = await signIn();
    expect((await call("/me", { cookie, now: NOW + DAY / 2 })).setCookie).toBeNull(); // no write for every visit
    const later = await call("/me", { cookie, now: NOW + 20 * DAY });
    expect(later.setCookie).toContain(cookie);
    expect((await call("/me", { cookie, now: NOW + 45 * DAY })).status).toBe(200);
    expect((await call("/me", { cookie, now: NOW + 76 * DAY })).status).toBe(401);
  });

  it("is replaced when another person signs in with the same browser", async () => {
    const first = await signIn(ASHA);
    await signIn(MEERA, { cookie: first.cookie });
    expect((await call("/me", { cookie: first.cookie })).status).toBe(401);
  });

  it.each(["", "__Host-nana=", `__Host-nana=${"0".repeat(64)}`, `__Host-nana=${"a".repeat(64)}' OR 1=1 --`])("is not opened by the cookie %j", async (cookie) => {
    await signIn();
    expect((await call("/me", { cookie })).status).toBe(401);
  });

  it("cannot be used from another site", async () => {
    const { cookie } = await signIn();
    for (const origin of ["https://evil.example", null]) {
      expect((await call("/me", { method: "DELETE", cookie, origin })).status).toBe(403);
      expect((await signIn({}, { origin })).status).toBe(403);
    }
    expect((await call("/me", { cookie })).status).toBe(200);
  });
});

describe("a person's data", () => {
  it("is only their own in the download", async () => {
    const asha = await signIn(ASHA);
    await signIn(MEERA);
    const { data } = await call("/me/data", { cookie: asha.cookie });
    expect(data.account).toMatchObject({ email: "asha@example.com", name: "Asha Rao" });
    expect(data.sessions).toHaveLength(1);
    expect(JSON.stringify(data)).not.toMatch(/meera|token_hash/i);
  });

  it("is all gone after deleting the account, and nobody else's is", async () => {
    const asha = await signIn(ASHA);
    await signIn(ASHA);
    const meera = await signIn(MEERA);
    expect(await call("/me", { method: "DELETE", cookie: asha.cookie })).toMatchObject({ status: 200, data: { deleted: true } });
    expect((await call("/me", { cookie: asha.cookie })).status).toBe(401);
    expect((await call("/me", { cookie: meera.cookie })).status).toBe(200);
    expect([await rows("users"), await rows("sessions")]).toEqual([1, 1]);
  });

  it("is in tables that the download and the deletion both know", async () => {
    const tables = await env.DB.prepare("SELECT m.name FROM sqlite_master m, pragma_table_info(m.name) c WHERE m.type = 'table' AND c.name = 'user_id' ORDER BY m.name").all<{ name: string }>();
    expect(Object.keys(PERSONAL_TABLES).sort()).toEqual(tables.results.map((table) => table.name));
  });

  it.each(["GET /me", "GET /me/data", "DELETE /me"])("needs a sign-in: %s", async (route) => {
    const [method, path] = route.split(" ") as [string, string];
    expect((await call(path, { method })).status).toBe(401);
  });
});

describe("the off switch", () => {
  it.each<Partial<Env>>([{ NANA: "off" }, { GOOGLE_CLIENT_ID: "" }])("closes Nana and nothing else: %j", async (overrides) => {
    expect(await call("/config", { env: overrides })).toMatchObject({ status: 200, data: { open: false } });
    expect((await signIn({}, { env: overrides })).status).toBe(503);
    expect((await call("/me", { env: overrides })).status).toBe(503);
    expect((await handleApi(new Request(`${SITE}/api/health`), { ...env, ...overrides })).status).toBe(200);
  });
});

describe("test sign-in", () => {
  const dev = { NANA_DEV_SIGN_IN: "yes", GOOGLE_CLIENT_ID: "" };
  const post = (more: Call) => call("/session", { method: "POST", body: { testName: "Asha Rao" }, ...more });

  it("works on the tester's own computer", async () => {
    expect(await post({ site: "http://localhost:8787", env: dev })).toMatchObject({ status: 200, data: { email: "asha-rao@example.test" } });
  });
  it("never works on the live site, or without the setting", async () => {
    expect((await post({ env: { ...dev, GOOGLE_CLIENT_ID: CLIENT } })).status).toBe(401);
    expect((await post({ site: "http://localhost:8787", env: {} })).status).toBe(401);
    expect((await call("/config")).data.testSignIn).toBe(false);
  });
});
