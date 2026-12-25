/**
 * Worker entry point.
 *   fetch:     /api/* routes; everything else is the static web app (ASSETS).
 *   scheduled: one ingest unit per cron tick (see ingest.ts).
 */
import { SearchRequestSchema } from "../core/types";
import { getJob } from "./db";
import type { Env } from "./env";
import { runNextUnit } from "./ingest";
import { ensureSchema } from "./schema";
import { searchJobs, sourceStatuses } from "./search";

const MAX_BODY_BYTES = 64 * 1024;
const SECURITY_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

export function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...SECURITY_HEADERS, ...extra } });
}

function problem(status: number, message: string, detail?: unknown): Response {
  return json({ error: message, ...(detail === undefined ? {} : { detail }) }, status);
}

/** Constant-time comparison, so the admin token cannot be guessed one character at a time. */
function sameSecret(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  let diff = left.length ^ right.length;
  for (let i = 0; i < Math.max(left.length, right.length); i++) diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  return diff === 0;
}

async function readJson(request: Request): Promise<unknown> {
  const length = Number(request.headers.get("Content-Length") ?? 0);
  if (length > MAX_BODY_BYTES) throw new RangeError("body too large");
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) throw new RangeError("body too large");
  return JSON.parse(text);
}

async function turnstileOk(env: Env, request: Request): Promise<boolean> {
  if (!env.TURNSTILE_SECRET_KEY) return true;
  const token = request.headers.get("X-Turnstile-Token");
  if (!token) return false;
  const form = new FormData();
  form.append("secret", env.TURNSTILE_SECRET_KEY);
  form.append("response", token);
  const ip = request.headers.get("CF-Connecting-IP");
  if (ip) form.append("remoteip", ip);
  const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form });
  const outcome = (await response.json()) as { success?: boolean };
  return outcome.success === true;
}

export async function handleApi(request: Request, env: Env, now = Date.now()): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  // Creates the tables on a brand-new database (first request after a deploy from GitHub).
  await ensureSchema(env.DB);

  if (path === "/api/health" && request.method === "GET") {
    const row = await env.DB.prepare("SELECT COUNT(*) AS jobs FROM jobs").first<{ jobs: number }>();
    return json({ ok: true, jobs: row?.jobs ?? 0, version: env.CF_VERSION_METADATA?.id ?? null });
  }

  if (path === "/api/config" && request.method === "GET") {
    return json({ turnstileSiteKey: env.TURNSTILE_SECRET_KEY ? (env.TURNSTILE_SITE_KEY ?? null) : null });
  }

  if (path === "/api/search" && request.method === "POST") {
    if (env.SEARCH_LIMITER) {
      const key = request.headers.get("CF-Connecting-IP") ?? "unknown";
      const { success } = await env.SEARCH_LIMITER.limit({ key });
      if (!success) return problem(429, "Too many searches. Please wait a minute and try again.");
    }
    if (!(await turnstileOk(env, request))) return problem(403, "The bot check did not pass. Reload the page and try again.");
    let body: unknown;
    try {
      body = await readJson(request);
    } catch (error) {
      return problem(error instanceof RangeError ? 413 : 400, error instanceof RangeError ? "Request too large." : "Request body is not valid JSON.");
    }
    const parsed = SearchRequestSchema.safeParse(body);
    if (!parsed.success) return problem(400, "Invalid search request.", parsed.error.issues.slice(0, 5));
    return json(await searchJobs(env, parsed.data, now));
  }

  const jobMatch = /^\/api\/jobs\/([a-f0-9]{32})$/.exec(path);
  if (jobMatch && request.method === "GET") {
    const job = await getJob(env.DB, jobMatch[1]!);
    return job ? json(job) : problem(404, "Job not found. It may have closed.");
  }

  if (path === "/api/sources" && request.method === "GET") {
    return json(await sourceStatuses(env.DB, env));
  }

  if (path === "/api/admin/ingest" && request.method === "POST") {
    // Hidden unless an admin token is configured, so the endpoint does not exist by default.
    if (!env.ADMIN_TOKEN) return problem(404, "Not found.");
    const auth = request.headers.get("Authorization") ?? "";
    if (!sameSecret(auth, `Bearer ${env.ADMIN_TOKEN}`)) return problem(401, "Unauthorized.");
    const report = await runNextUnit(env, (input, init) => fetch(input, init), now, url.searchParams.get("unit") ?? undefined);
    return json(report);
  }

  return problem(404, "Not found.");
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(request, env);
      } catch (error) {
        console.error("api error", (error as Error).message);
        return problem(500, "Something went wrong on our side. Please try again.");
      }
    }
    return env.ASSETS.fetch(request);
  },

  async scheduled(_controller, env, ctx): Promise<void> {
    ctx.waitUntil(
      runNextUnit(env, (input, init) => fetch(input, init), Date.now()).then((report) => console.log("ingest", JSON.stringify(report))),
    );
  },
} satisfies ExportedHandler<Env>;
