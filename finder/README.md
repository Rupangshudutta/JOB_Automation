# Job Finder (Cloudflare)

A login-free website: upload a resume, tick India / International and Remote / Hybrid / Office, and get ranked, explained jobs from sources whose terms allow it. The resume is never sent to this site's server. AI is optional and uses the visitor's own API key or local LLM, called from their browser.

- System overview, diagrams, checkbox rule and scoring: [../README.md](../README.md)
- Run it on your laptop, including how to fill the empty job list: [../README.md#run-it-on-your-laptop](../README.md#run-it-on-your-laptop)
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

The repo is ready for Cloudflare's GitHub connection (Workers Builds): every push to `main` builds and deploys `finder/`. Nothing else in the repo is deployed.

### What already happens by itself

| Step | Handled by |
|---|---|
| Install packages | Workers Builds runs `npm ci` in `finder/`, on Node 22 (`finder/.node-version`) |
| Build the page | `wrangler deploy` runs `npm run build:web` first (`build.command` in `wrangler.jsonc`) |
| Create the D1 database | `wrangler.jsonc` has no `database_id`, so the first deploy creates `job-finder` and links it |
| Create the tables | The Worker creates them on its first request or cron run (`src/worker/schema.ts`); safe to repeat |
| Start filling jobs | The cron trigger runs every 5 minutes; sources without a key are skipped, not failed |
| Worker name | Workers Builds deploys under the name of the Worker you connect, even if it is not `job-finder` |

### Connect the repo (once)

1. Cloudflare dashboard: **Workers & Pages** > **Create** > **Import a repository**, and pick `JOB_Automation`.
2. Set these build settings (under **Advanced settings** if they are hidden):

   | Setting | Value |
   |---|---|
   | Project name | `job-finder` |
   | Root directory (Path) | `finder` |
   | Build command | leave empty |
   | Deploy command | `npx wrangler deploy` |
   | Production branch | `main` |

   The root directory is the one setting that matters: the repo root has no Worker, so a build there fails with "Could not detect a directory containing static files" or "Missing entry-point".
3. Save and deploy. The first build takes a few minutes. Open `https://job-finder.<your-subdomain>.workers.dev/api/health`; it should answer `{"ok":true,"jobs":0}`.
4. Optional, after the first deploy: **Settings** > **Build** > **Build watch paths**, include `finder/*`, so changes to Nana do not redeploy the site. Turn off **Builds for non-production branches** for now; preview copies of the site would share the same database.

### Add keys (all optional)

In the Worker: **Settings** > **Variables and Secrets** > **Add**, type **Secret**. A source without its key is skipped and `/api/sources` shows "API key not set".

| Name | What it does |
|---|---|
| `ADZUNA_APP_ID`, `ADZUNA_APP_KEY` | Adzuna jobs for the 7 countries in `config/sources.json`, India included (Adzuna offers 16). The main source of Indian office and hybrid jobs. Free sign-up at developer.adzuna.com |
| `HIMALAYAS_API_KEY` | Higher Himalayas limits (60 requests a minute, 10,000 a day) |
| `ADMIN_TOKEN` | Turns on `POST /api/admin/ingest` to fill the index faster on day one |
| `TURNSTILE_SECRET_KEY` | Bot check on search. Also put the public site key in `vars.TURNSTILE_SITE_KEY` in `wrangler.jsonc` |

A secret added there is live right away and never goes in the repo. The values in `vars` (`DAILY_WRITE_BUDGET`, `TURNSTILE_SITE_KEY`) come from `wrangler.jsonc` on every deploy, so change them in the file, not in the dashboard.

To fill the index faster than the cron does (each call runs the next due source):

```bash
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" https://job-finder.<your-subdomain>.workers.dev/api/admin/ingest
```

`GET /api/sources` shows each source's status.

### Deploy from your laptop instead

```bash
cd finder
npm ci
npx wrangler login
npm run deploy        # builds the page, creates the database on first deploy, deploys
npx wrangler secret put ADZUNA_APP_ID   # and the other keys above
```

### If a build fails

| Message in the build log | Fix |
|---|---|
| `Could not detect a directory containing static files`, or `Missing entry-point` | Root directory is not `finder`. Fix it under **Settings** > **Build**, then start a new build |
| The same error again after a retry | A retry rebuilds the old commit. Push to `main` to build the latest code |
| No build starts after a push | Add the repo to Cloudflare's GitHub app: GitHub **Settings** > **Applications** > **Installed GitHub Apps** > **Cloudflare** > **Configure** |
| `The name in your Wrangler configuration file ... must match` | Rename the connected Worker to `job-finder`, or change `name` in `wrangler.jsonc` |
| A `namespace_id` error on `SEARCH_LIMITER` | Another Worker in your account uses `4201`; change it in `wrangler.jsonc` |
| `npm ci` fails on peer dependencies | `finder/.npmrc` must be in the repo (it sets `legacy-peer-deps`) |

### Before you share the link

Read each source's terms again, check the Adzuna label against Adzuna's current logo rules, and add a privacy notice page.

## Use your own AI

The browser calls the model directly with the OpenAI-compatible `/v1/chat/completions` API. Open **AI settings** on the site, pick a preset, and press **Test connection**: it checks the server, a plain chat and JSON output, and says which step failed.

**Google Gemini.** Choose **My API key**, paste the key from [Google AI Studio](https://aistudio.google.com/apikey), test, save. The preset holds Google's OpenAI-compatible address and a Flash model; if your key does not offer that model, the test picks the newest Flash it does offer. With a free key, [Google's terms](https://ai.google.dev/gemini-api/terms) allow it to use what is sent to improve its products and let people read it, and ask you not to send personal information. The page takes email addresses and phone numbers out of the resume text before any cloud call; names and employers stay in.

**llamafile or llama.cpp.** Start the server, wait until it says it is listening, then choose **A model on this computer**:

```powershell
.\llamafile.exe --server --model your-model.gguf --port 8080 -c 8192 -np 1 --cors-origins "https://<your-worker>.workers.dev"
```

| Option | Why |
|---|---|
| `--port 8080` | Matches the preset. Newer versions default to 9931; whatever you use, the base URL must match |
| `-c 8192 -np 1` | One request at a time with 8,192 tokens of room. With 4,096 a long resume plus a thinking model's notes may not fit. Use more only if memory allows |
| `--cors-origins` | Only your site can use the model. Without it any website you open can. If your version refuses the option, leave it out and close the server when you finish |
| `--api-key <secret>` | Optional. Put the same value in the API key field |

The client streams local answers, caps llama.cpp thinking at 1,024 tokens, drops `<think>` text, trims the resume to fit the context, and sends 10 jobs in batches of 5 for re-ranking.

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

**LM Studio.** Developer tab, start the server, Server settings: turn on **Enable CORS**, and **Require Authentication** (paste that token as the API key). Load the model with a context length of 8,192 or more.

**Chrome.** From Chrome 142, a public HTTPS site calling `localhost` asks for "local network access". Choose Allow. The client sends `targetAddressSpace: "loopback"` with those requests, as Chrome's Local Network Access guide requires. Firefox and Safari have not been tested.

**Other cloud keys.** Any OpenAI-compatible provider (OpenAI, OpenRouter, Groq presets included). The key is kept in `sessionStorage` (gone when the tab closes) unless the visitor ticks Remember. A strict Content Security Policy (`src/web/public/_headers`) allows scripts only from this site and Cloudflare Turnstile, which protects the key from injected code. Some providers refuse browser calls; the test says so.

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

`migrations/0001_init.sql`, which the Worker also applies itself on first use (`src/worker/schema.ts`; a test keeps the two identical):

| Table | Holds |
|---|---|
| `jobs` | One row per job, facts only: source, URLs, title, company, location, `work_mode`, `work_mode_inferred`, `countries`, `remote_scope`, `in_india`, `international`, skill slugs, `experience_min`, `posted_at`, plain-text description (Adzuna: excerpt), credit, content hash, ingest unit, first and last seen |
| `jobs_fts` | FTS5 index on title, company and skills, kept in step by triggers |
| `source_state` | Per unit: status, last run, next run, last error, last count |
| `usage_daily` | D1 rows written per UTC day, so ingest stops before the free limit |

Nothing about visitors is stored on the server.

### In the visitor's browser

| Key | Holds | Gone when |
|---|---|---|
| `localStorage` `jobfinder.saved` | Resume text, profile fields as typed, search choices | **Clear saved data** |
| `localStorage` `jobfinder.llm` | AI provider, address, model; the API key only if Remember is ticked | **Clear saved data**, or saving other settings |
| `sessionStorage` `jobfinder.llm.key` | The API key when Remember is not ticked | The tab closes |

Search results are not kept; press **Find jobs** again after a refresh.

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
| `src/worker/schema.ts` | Creates the tables on a new database; safe to repeat |
| `src/web/main.ts` | The page (plain TypeScript; untrusted text only via `textContent`) |
| `src/web/llm.ts`, `ai.ts` | Provider presets, OpenAI-compatible client, connection test, profile extraction, re-rank |
| `src/web/saved.ts` | What the page remembers between visits |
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
npm test          # vitest, 102 tests
npm run typecheck # Worker and web configs
```

| Suite | What it proves |
|---|---|
| `test/classify.test.ts` | 24 real-looking location strings classify as expected |
| `test/core.test.ts` | Skills, text helpers, profile extraction, scoring, the checkbox rule |
| `test/sources.test.ts` | Each adapter against recorded responses (Nana's fixtures, plus a hand-written Adzuna one) |
| `test/worker.test.ts` | Ingest and every API route on a real local D1 with the real migration; the SQL scope rule returns exactly what `core/scope.ts` does for 32 box combinations |
| `test/schema.test.ts` | An empty database gets its tables on the first API call, and running the schema again is safe |
| `test/web/*.test.ts` | The page and the guide in happy-dom: profile drafting, request body, safe rendering of hostile job text, saved data after a refresh, the AI client against faked replies |

Not covered by automated tests: real network calls to the job sources (they run only after deploy), PDF and DOCX parsing in a real browser, and real LLM providers or local servers.

## Known gaps

- The skills dictionary covers tech roles only; other professions get weaker matches.
- No accounts or saved searches (Adzuna's free licence does not cover listings behind a login).
- A rare role has no live fallback search yet; results come only from the index.
- Firefox and Safari behaviour with a local LLM is untested.
