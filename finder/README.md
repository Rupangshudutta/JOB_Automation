# Job Finder (Cloudflare)

A login-free website: upload a resume, tick India / International and Remote / Hybrid / Office, and get ranked, explained jobs from sources whose terms allow it. The resume stays in the browser. AI is optional and uses the visitor's own API key or local LLM, called from their browser.

- System overview, diagrams, checkbox rule and scoring: [../README.md](../README.md)
- Interactive guide (runs the real matching code): `src/web/guide.html`, served at `/guide.html`

## Contents

- [Deploy to Cloudflare](#deploy-to-cloudflare)
- [Use your own AI](#use-your-own-ai)
- [How ingest works](#how-ingest-works)
- [API](#api)
- [Data model](#data-model)
- [Code map](#code-map)
- [Limits and costs](#limits-and-costs)
- [Testing](#testing)
- [Known gaps](#known-gaps)

## Deploy to Cloudflare

Nothing here deploys by itself; these are the steps to run once.

1. **Install and sign in**
   ```bash
   cd finder
   npm ci
   npx wrangler login
   ```
2. **Create the database** and paste the `database_id` it prints into `wrangler.jsonc` (replace `REPLACE_WITH_YOUR_D1_DATABASE_ID`).
   ```bash
   npx wrangler d1 create job-finder
   ```
3. **Create the tables**
   ```bash
   npm run db:migrate:remote
   ```
4. **Add secrets** (each is optional; a source without its key is skipped and shown as "API key not set"):
   ```bash
   npx wrangler secret put ADZUNA_APP_ID        # from developer.adzuna.com (India + 15 countries)
   npx wrangler secret put ADZUNA_APP_KEY
   npx wrangler secret put HIMALAYAS_API_KEY    # optional: raises Himalayas limits to 60/min, 10,000/day
   npx wrangler secret put ADMIN_TOKEN          # optional: enables POST /api/admin/ingest
   npx wrangler secret put TURNSTILE_SECRET_KEY # optional: bot check on search
   ```
   For Turnstile, also put the site key in `vars.TURNSTILE_SITE_KEY` in `wrangler.jsonc` (it is public).
5. **Check the build, then deploy**
   ```bash
   npm run build            # typecheck + web build + Worker bundle (dry run)
   npm run deploy
   ```
6. **Fill the index faster on day one** (optional; otherwise the cron fills it over a few hours):
   ```bash
   curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" https://<your-worker>.workers.dev/api/admin/ingest
   ```
   Each call runs the next due unit. `?unit=remoteok` runs a named one. `GET /api/sources` shows every unit's status.
7. **Before you share the link:** read each source's terms again, check the Adzuna label against Adzuna's current logo rules, and add a privacy notice page.

The `namespace_id` of the rate limiter (`4201`) must be unique in your Cloudflare account; change it if another Worker already uses it.

## Use your own AI

The browser calls the model directly with the OpenAI-compatible `/v1/chat/completions` API. Open **AI settings** on the site, pick a preset, and press **Test connection**: it checks the server, a plain chat and JSON output, and says which step failed.

**Ollama.** Allow only your site's origin. Ollama has no login, so `*` would let every website use your model.

```powershell
# Windows (PowerShell), then quit and restart Ollama from the tray
setx OLLAMA_ORIGINS "https://<your-worker>.workers.dev"
```
```bash
# macOS, then restart the Ollama app
launchctl setenv OLLAMA_ORIGINS "https://<your-worker>.workers.dev"
# Linux (systemd): add Environment="OLLAMA_ORIGINS=https://<your-worker>.workers.dev" under [Service]
sudo systemctl edit ollama.service && sudo systemctl daemon-reload && sudo systemctl restart ollama
```

**LM Studio.** Developer tab, start the server, Server settings: turn on **Enable CORS**, and **Require Authentication** (paste that token as the API key).

**Chrome.** From Chrome 142, a public HTTPS site calling `localhost` asks for "local network access". Choose Allow. The client sends `targetAddressSpace: "loopback"` with those requests, as Chrome's Local Network Access guide requires. Firefox and Safari have not been tested.

**Cloud key.** Any OpenAI-compatible provider (OpenAI, OpenRouter, Groq presets included). The key is kept in `sessionStorage` (gone when the tab closes) unless the visitor ticks Remember. A strict Content Security Policy (`src/web/public/_headers`) allows scripts only from this site and Cloudflare Turnstile, which protects the key from injected code. Some providers refuse browser calls; the test says so.

## How ingest works

`config/sources.json` becomes about 40 **units** (one feed, one search, or one company board each). A cron trigger every 5 minutes runs the single most overdue unit whose secrets are set.

```mermaid
flowchart TB
    T["Cron tick"] --> P{"Most overdue unit<br/>with its secrets set?"}
    P -- none --> Z["Do nothing"]
    P -- unit --> B{"Today's D1 writes<br/>under budget?"}
    B -- no --> S["Mark skipped,<br/>retry after midnight UTC"]
    B -- yes --> F["Fetch source<br/>polite client"]
    F -- "403 / 429" --> BL["blocked: back off 4 intervals"]
    F -- "404 / 410" --> G["gone: back off 4 intervals"]
    F -- ok --> N["Normalize: clean HTML,<br/>classify place, find skills"]
    N --> H{"Content hash<br/>changed?"}
    H -- no --> R["Read only<br/>touch last_seen once a day"]
    H -- yes --> W["Upsert row + FTS"]
    W --> E["Expire jobs unseen 21 days"]
    R --> E
    E --> ST["Record status and next run"]
```

To add a company, add one line to `companies` with its board slug (the part after `boards.greenhouse.io/`, `jobs.lever.co/` or `jobs.ashbyhq.com/`). A wrong slug shows as `gone` on `/api/sources` and never affects other units. The three companies shipped are the ones whose recorded responses the tests use; add the Indian and global employers you care about.

## API

All responses are JSON with `Cache-Control: no-store`. Errors are `{ "error": "<plain sentence>", "detail"?: [...] }`.

| Method and path | Body | Returns |
|---|---|---|
| `POST /api/search` | `SearchRequest` (below), header `X-Turnstile-Token` when Turnstile is on | `{ matches: JobMatch[], candidates, sources: SourceStatus[] }`. 400 bad input, 403 bot check, 413 body over 64 KB, 429 over 20 searches a minute per IP |
| `GET /api/jobs/:id` | none | One `JobRecord`, or 404 when it has closed |
| `GET /api/sources` | none | Status of every unit: `ok`, `empty`, `blocked`, `gone`, `error`, `skipped`, `never` |
| `GET /api/config` | none | `{ turnstileSiteKey }` |
| `GET /api/health` | none | `{ ok, jobs }` |
| `POST /api/admin/ingest[?unit=]` | header `Authorization: Bearer <ADMIN_TOKEN>` | The ingest report. 404 when no token is configured |

```ts
interface SearchRequest {
  profile: {
    headline: string | null;
    targetRoles: string[];                 // up to 8
    skills: { name: string; evidence?: string }[];
    totalYears: number | null;
    seniority: "intern" | "junior" | "mid" | "senior" | "lead" | null;
    homeCountry: string | null;            // ISO alpha-2
  };
  mode: "auto" | "role" | "headline";      // auto = search with the profile's roles
  text?: string;                           // the typed role or headline
  where?: ("india" | "international")[];   // empty = any
  how?: ("remote" | "hybrid" | "office")[];// empty = any
  includeUnclear?: boolean;
  postedWithinDays?: number;               // 1-90
  limit?: number;                          // 1-50, default 30
}
```

The schemas are written once with Zod in `src/core/types.ts`; the API validates with them and the browser validates LLM output with them.

## Data model

`migrations/0001_init.sql`:

| Table | Holds |
|---|---|
| `jobs` | One row per job, facts only: source, URLs, title, company, location, `work_mode`, `work_mode_inferred`, `countries`, `remote_scope`, `in_india`, `international`, skill slugs, `experience_min`, `posted_at`, plain-text description (Adzuna: excerpt), credit, content hash, ingest unit, first and last seen |
| `jobs_fts` | FTS5 index on title, company and skills, kept in step by triggers |
| `source_state` | Per unit: status, last run, next run, last error, last count |
| `usage_daily` | D1 rows written per UTC day, so ingest stops before the free limit |

Nothing about visitors is stored.

## Code map

| File | Responsibility |
|---|---|
| `src/core/types.ts` | Zod schemas and shared types |
| `src/core/skills.ts` | Skills dictionary (tech roles), used on resumes and job descriptions alike |
| `src/core/classify.ts` | Location text to work mode, countries, India / International |
| `src/core/scope.ts` | The checkbox rule |
| `src/core/score.ts` | Deterministic score, hard filter, ranking |
| `src/core/profile.ts` | Rule-based resume to profile |
| `src/core/text.ts` | HTML to text, canonical URLs, hashing, required years, title words |
| `src/sources/*` | One adapter per source, polite HTTP client, normalization |
| `src/worker/index.ts` | Routes, rate limit, Turnstile, admin auth, cron entry |
| `src/worker/search.ts` | Scope rule as SQL, FTS query, ranking |
| `src/worker/ingest.ts`, `units.ts`, `db.ts` | Scheduled ingest and all SQL |
| `src/web/main.ts` | The page (plain TypeScript; untrusted text only via `textContent`) |
| `src/web/llm.ts`, `ai.ts` | OpenAI-compatible client, profile extraction, re-rank |
| `src/web/extract.ts` | PDF, DOCX and TXT to text in the browser |
| `src/web/guide.*` | The interactive guide |

## Limits and costs

Facts from Cloudflare's docs, checked Dec 24, 2026:

| Limit | Workers Free | What the code does |
|---|---|---|
| CPU per request or cron run | 10 ms | One small unit per tick, descriptions cut to 6,000 characters, at most 300 candidates scored per search |
| Outside requests per run | 50 | A unit makes at most 3 |
| Cron triggers per account | 5 | Uses 1 |
| D1 rows written per day | 100,000 | Writes only changed jobs; stops ingest at `DAILY_WRITE_BUDGET` (80,000) |
| D1 rows read per day | 5,000,000 | Searches read through indexes and FTS |

On the free plan, a large feed page can occasionally run past 10 ms of CPU; Cloudflare allows some overrun but stops a Worker that does it often. If `/api/sources` shows repeated errors, the Workers Paid plan ($5 a month minimum) raises CPU to 30 seconds per run.

Adzuna's free request allowance is set per account and was not visible without a key; 35 Adzuna units every 6 hours make about 140 calls a day. Lower `countries`, `queries` or `everyMinutes` if your account allows fewer.

## Testing

```bash
npm test          # vitest
npm run typecheck # Worker and web configs
```

| Suite | What it proves |
|---|---|
| `test/classify.test.ts` | 24 real-looking location strings classify as expected |
| `test/core.test.ts` | Skills, text helpers, profile extraction, scoring, the checkbox rule |
| `test/sources.test.ts` | Each adapter against recorded responses (Nana's fixtures, plus a hand-written Adzuna one) |
| `test/worker.test.ts` | Ingest and every API route on a real local D1 with the real migration; the SQL scope rule returns exactly what `core/scope.ts` does for 32 box combinations |
| `test/web/*.test.ts` | The page and the guide in happy-dom: profile drafting, request body, safe rendering of hostile job text |

Not covered by automated tests: real network calls to the job sources (they run only after deploy), real PDF and DOCX parsing in a browser, and real LLM providers.

## Known gaps

- The skills dictionary covers tech roles only; other professions get weaker matches.
- No accounts or saved searches (Adzuna's free licence does not cover listings behind a login).
- A rare role has no live fallback search yet; results come only from the index.
- Firefox and Safari behaviour with a local LLM is untested.
