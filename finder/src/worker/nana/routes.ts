/**
 * Nana's API, under /api/nana/. Everything except `config` and signing in needs a signed-in person.
 */
import { z } from "zod";
import { AddJobsSchema, FitSchema, MoveSchema, STATES } from "../../core/applications";
import { PastedJobSchema } from "../../core/pasted";
import { ForgetAnswerSchema, ForgetFormAnswerSchema, SaveAnswersSchema, SaveFormAnswersSchema, SaveKeywordsSchema, SaveProfileSchema, StoredEmailSchema, StoredFormSchema, StoredResumeSchema } from "../../core/profile-data";
import type { Env } from "../env";
import { json, problem, readJson } from "../http";
import { checkOldestSource } from "../ingest";
import { isListed } from "../listed";
import { SignInError, verifyGoogleToken, type GoogleAccount } from "./google";
import { FindContactSchema, HunterError, findAtHunter } from "./hunter";
import { Person } from "./person";

/** "__Host-" makes the browser keep the cookie to this exact site, over https only. */
const COOKIE = "__Host-nana";
const COOKIE_DAYS = 30;
const cookie = (value: string, maxAge: number): string => `${COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
const signedInCookie = (token: string): string => cookie(token, COOKIE_DAYS * 86_400);

const readCookie = (request: Request): string | null => new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]{64})(?:;|$)`).exec(request.headers.get("Cookie") ?? "")?.[1] ?? null;

const isLocalhost = (url: URL): boolean => url.hostname === "localhost" || url.hostname === "127.0.0.1";
const devSignInAllowed = (env: Env, url: URL): boolean => env.NANA_DEV_SIGN_IN === "yes" && isLocalhost(url);

const SignInSchema = z.union([z.object({ credential: z.string().min(20).max(4096) }), z.object({ testName: z.string().trim().min(1).max(40) })]);

async function accountFrom(body: unknown, env: Env, url: URL, now: number): Promise<GoogleAccount> {
  const parsed = SignInSchema.safeParse(body);
  if (!parsed.success) throw new SignInError("The sign-in was not complete. Please try again.");
  if ("testName" in parsed.data) {
    if (!devSignInAllowed(env, url)) throw new SignInError("Test sign-in works only on your own computer.");
    const name = parsed.data.testName;
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    return { sub: `test:${slug}`, email: `${slug}@example.test`, name };
  }
  if (!env.GOOGLE_CLIENT_ID) throw new SignInError("Nana is not open yet.");
  return verifyGoogleToken(parsed.data.credential, env.GOOGLE_CLIENT_ID, (address) => fetch(address), now);
}

const who = (person: Person): { email: string; name: string } => ({ email: person.email, name: person.name });

interface Call {
  env: Env;
  person: Person;
  request: Request;
  now: number;
  /** The id in the address, for routes that have one. */
  id: string;
}

/** The body, checked. A wrong one ends the request with a 400. */
class BadBody extends Error {}
async function body<T>(request: Request, schema: z.ZodType<T>, maxBytes?: number): Promise<T> {
  const parsed = schema.safeParse(await readJson(request, maxBytes).catch(() => undefined));
  if (!parsed.success) throw new BadBody("That request was not complete. Reload the page and try again.");
  return parsed.data;
}

/** Room for the longest posting in a script that needs three bytes for each letter. */
const PASTED_BYTES = 96 * 1024;
/** Room for a resume with its older versions, up to seven in all. */
const RESUME_BYTES = 512 * 1024;
const NO_APPLICATION = "This job is not in your lists.";

/** What each route does for a signed-in person. ":id" stands for one 32-character id. */
const ROUTES: Record<string, (call: Call) => Promise<Response>> = {
  "GET /applications": async ({ person }) => json({ applications: await person.applications() }),
  "POST /applications": async ({ person, request, now }) => json(await person.addJobs(await body(request, AddJobsSchema), now)),
  "POST /applications/pasted": async ({ person, request, now }) => json(await person.addPasted(await body(request, PastedJobSchema, PASTED_BYTES), now)),
  "GET /applications/:id": async ({ person, id }) => {
    const application = await person.application(id);
    return application ? json(application) : problem(404, NO_APPLICATION);
  },
  "GET /applications/:id/listed": async ({ env, person, id }) => {
    const application = await person.application(id);
    return application ? json({ listed: await isListed(env.DB, (input, init) => fetch(input, init), application) }) : problem(404, NO_APPLICATION);
  },
  "POST /applications/:id/state": async ({ person, request, id, now }) => {
    const { from, to } = await body(request, MoveSchema);
    const result = await person.move(id, from, to, now);
    if (!result) return problem(404, NO_APPLICATION);
    if (result.moved) return json({ state: result.state });
    return json({ error: `Nothing was changed. This job is now in: ${STATES[result.state].label}.`, state: result.state }, 409);
  },
  "PUT /applications/:id/fit": async ({ person, request, id }) => ((await person.saveFit(id, await body(request, FitSchema))) ? json({ saved: true }) : problem(404, NO_APPLICATION)),
  "PUT /applications/:id/keywords": async ({ person, request, id, now }) =>
    (await person.saveData(id, "keywords", await body(request, SaveKeywordsSchema), now)) ? json({ saved: true }) : problem(404, NO_APPLICATION),
  "PUT /applications/:id/resume": async ({ person, request, id, now }) =>
    (await person.saveData(id, "resume", await body(request, StoredResumeSchema, RESUME_BYTES), now)) ? json({ saved: true }) : problem(404, NO_APPLICATION),
  "PUT /applications/:id/form": async ({ person, request, id, now }) =>
    (await person.saveData(id, "form", await body(request, StoredFormSchema), now)) ? json({ saved: true }) : problem(404, NO_APPLICATION),
  "PUT /applications/:id/email": async ({ person, request, id, now }) =>
    (await person.saveData(id, "email", await body(request, StoredEmailSchema), now)) ? json({ saved: true }) : problem(404, NO_APPLICATION),
  "POST /contacts/find": async ({ request }) => {
    const wanted = await body(request, FindContactSchema);
    try {
      return json({ contact: await findAtHunter(wanted, (input, init) => fetch(input, init)) });
    } catch (error) {
      if (error instanceof HunterError) return problem(502, error.message);
      throw error;
    }
  },
  // One source for each request, because a free Worker may work only for a moment. The screen asks again for the next one.
  "POST /sources/check": async ({ env, now }) => json(await checkOldestSource(env, (input, init) => fetch(input, init), now)),
  "GET /about": async ({ person }) => json(await person.about()),
  "PUT /profile": async ({ person, request, now }) => {
    await person.saveProfile(await body(request, SaveProfileSchema), now);
    return json({ saved: true });
  },
  "PUT /answers": async ({ person, request, now }) => {
    await person.saveAnswers((await body(request, SaveAnswersSchema)).answers, now);
    return json({ saved: true });
  },
  "POST /answers/forget": async ({ person, request }) => {
    await person.forgetAnswer((await body(request, ForgetAnswerSchema)).key);
    return json({ forgotten: true });
  },
  "PUT /form-answers": async ({ person, request, now }) => {
    await person.saveFormAnswers((await body(request, SaveFormAnswersSchema)).answers, now);
    return json({ saved: true });
  },
  "POST /form-answers/forget": async ({ person, request }) => {
    await person.forgetFormAnswer(await body(request, ForgetFormAnswerSchema));
    return json({ forgotten: true });
  },
  "GET /me": async ({ person }) => json(who(person)),
  "DELETE /me": async ({ person }) => {
    await person.deleteAccount();
    return json({ deleted: true }, 200, { "Set-Cookie": cookie("", 0) });
  },
  "GET /me/data": async ({ person }) => json(await person.export(), 200, { "Content-Disposition": 'attachment; filename="nana-my-data.json"' }),
};

export async function handleNana(request: Request, env: Env, now: number): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.slice("/api/nana".length);
  const open = env.NANA === "on" && (Boolean(env.GOOGLE_CLIENT_ID) || devSignInAllowed(env, url));

  if (path === "/config" && request.method === "GET") {
    return json({ open, googleClientId: env.GOOGLE_CLIENT_ID || null, testSignIn: devSignInAllowed(env, url) });
  }
  if (!open) return problem(503, "Nana is not open right now. Find jobs works as usual.");

  if (env.NANA_LIMITER) {
    const { success } = await env.NANA_LIMITER.limit({ key: request.headers.get("CF-Connecting-IP") ?? "unknown" });
    if (!success) return problem(429, "Too many requests. Please wait a minute and try again.");
  }
  // Browsers always send Origin with these requests. Another site must not be able to act with this person's cookie.
  if (request.method !== "GET" && request.headers.get("Origin") !== url.origin) return problem(403, "This request did not come from Nana's own page.");

  const token = readCookie(request);

  if (path === "/session" && request.method === "POST") {
    let sent: unknown;
    try {
      sent = await readJson(request, 8 * 1024);
    } catch {
      return problem(400, "The sign-in was not complete. Please try again.");
    }
    try {
      const signedIn = await Person.signIn(env.DB, await accountFrom(sent, env, url, now), now);
      if (token) await Person.signOut(env.DB, token); // this browser's earlier session, perhaps another person's
      return json(who(signedIn.person), 200, { "Set-Cookie": signedInCookie(signedIn.token) });
    } catch (error) {
      if (error instanceof SignInError) return problem(401, error.message);
      throw error;
    }
  }

  if (path === "/session" && request.method === "DELETE") {
    if (token) await Person.signOut(env.DB, token);
    return json({ signedOut: true }, 200, { "Set-Cookie": cookie("", 0) });
  }

  const id = /\/([a-f0-9]{32})(?=\/|$)/.exec(path)?.[1] ?? "";
  const handler = ROUTES[`${request.method} ${id ? path.replace(id, ":id") : path}`];
  if (!handler) return problem(404, "Not found.");
  const session = token ? await Person.fromToken(env.DB, token, now) : null;
  if (!session) return problem(401, "Please sign in.");
  const response = await handler({ env, person: session.person, request, now, id }).catch((error: unknown) => {
    if (error instanceof BadBody) return problem(400, error.message);
    throw error;
  });
  if (session.renewed && !response.headers.has("Set-Cookie")) response.headers.append("Set-Cookie", signedInCookie(token!));
  return response;
}
