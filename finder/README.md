# Job Finder and Nana (Cloudflare)

**Find jobs** needs no login: upload a resume, tick India / International and Remote / Hybrid / Office, and get ranked, explained jobs from sources whose terms allow it. The resume is never sent to this site's server there. **Nana**, at `/nana`, needs a Google sign-in and stores what a person saves (see [Data model](#data-model)). AI is optional in Find jobs and uses the visitor's own API key or local LLM, called from their browser.

- System overview, diagrams, checkbox rule and scoring: [../README.md](../README.md)
- Run it on your laptop: [../README.md#run-it-on-your-laptop](../README.md#run-it-on-your-laptop)
- Interactive guide (runs the real matching code): `src/web/guide.html`, served at `/guide.html`

## Contents

- [Deploy to Cloudflare](#deploy-to-cloudflare)
- [Open Nana](#open-nana)
- [Use your own AI](#use-your-own-ai)
- [Go with AI](#go-with-ai)
- [The browser extension](#the-browser-extension)
- [Emails to the hiring team](#emails-to-the-hiring-team)
- [How ingest works](#how-ingest-works)
- [API](#api)
- [Data model](#data-model)
- [Code map](#code-map)
- [Limits and costs](#limits-and-costs)
- [Testing](#testing)
- [Known gaps](#known-gaps)

## Deploy to Cloudflare

Every push to `main` deploys the site. [`ci.yml`](../.github/workflows/ci.yml) runs the finder's checks, then its **Deploy Finder to Cloudflare** job runs `wrangler deploy` and asks the live site whether it serves the new version. Pull requests run the checks only.

### Turn it on (once)

1. **Make a token.** In the Cloudflare account that has `job-finder`, open **Manage account** > **Account API tokens** > **Create Token**. Under **Permission policies** open the **Custom** list and choose **Edit Cloudflare Workers**. Limit it to that one account. No D1 permission is needed.
2. **Copy the account ID.** It is on the **Workers & Pages** page, under **Account details**.
3. **Save both in GitHub.** In this repo open **Settings** > **Secrets and variables** > **Actions** > **New repository secret**:

   | Name | Value |
   |---|---|
   | `CLOUDFLARE_API_TOKEN` | the token |
   | `CLOUDFLARE_ACCOUNT_ID` | the account ID |

4. **Deploy.** Push to `main`, or open **Actions** > **CI** > **Run workflow** on `main`.

Never put the token in a file or a message. If it leaks, roll it in Cloudflare and update the secret.

### What happens by itself

| Step | Handled by |
|---|---|
| Install packages | `npm ci`, so the versions are the ones in `package-lock.json`, Wrangler included |
| Build the page | `wrangler deploy` runs `npm run build:web` first (`build.command` in `wrangler.jsonc`) |
| Use the right database | `database_id` in `wrangler.jsonc` pins the live one. With the wrong Cloudflare account the deploy fails and does not make a second, empty site |
| Create the tables | The Worker creates them on its first request or cron run (`src/worker/schema.ts`); safe to repeat |
| Fill jobs | The cron trigger runs every 5 minutes; sources without a key are skipped, not failed |
| Check the live site | `scripts/check-live.mjs` compares the version in `/api/health` with the one just deployed |
| Two pushes close together | One deploy runs at a time, and a commit that is no longer the newest on `main` is not deployed |

The keys you add in Cloudflare (below) stay in place after each deploy. The Nana checks run too, but they do not hold back a Finder deploy, because no Finder code uses Nana.

### Undo a deploy

In Cloudflare open **job-finder** > **Deployments** and roll back to the earlier version, then revert the commit on `main`. Without the revert, the next push deploys the same code again.

### Why not Cloudflare's own GitHub connection?

Cloudflare's app for GitHub is meant to link one GitHub account to one Cloudflare account, and pushes to this repo never started a build. GitHub Actions does the same job without touching that app or other projects that use it. If the Worker is still connected to this repo under **Settings** > **Builds**, disconnect it there, so a push cannot deploy twice.

### Deploy your own copy

Delete the `database_id` line in `wrangler.jsonc`; the first deploy then creates a D1 database named `job-finder` and links it. In `ci.yml`, change the repository name in the `deploy` job's `if:`.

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
npm run deploy        # builds the page and deploys
npx wrangler secret put ADZUNA_APP_ID   # and the other keys above
```

### If a deploy fails

Open **Actions**, the failed run, then **Deploy Finder to Cloudflare**.

| Message | Fix |
|---|---|
| `Not deployed. Add these repository secrets` | Add the named secrets (see [Turn it on](#turn-it-on-once)), then press **Re-run failed jobs** |
| `Authentication error` | The token is wrong, expired or made for another account. Make a new one and update the secret |
| The D1 database was not found | `CLOUDFLARE_ACCOUNT_ID` belongs to a different account than the live site |
| `Not deployed: main has moved on` | Nothing to fix; the newer commit has its own run |
| `does not serve version` | Cloudflare took the deploy, but the site did not answer with it within two minutes. Open `/api/health`; if it shows an error, look at **job-finder** > **Logs** in Cloudflare |
| A `namespace_id` error on `SEARCH_LIMITER` | Another Worker in your account uses `4201`; change it in `wrangler.jsonc` |
| `npm ci` fails on peer dependencies | `finder/.npmrc` must be in the repo (it sets `legacy-peer-deps`) |

### Before you share the link

Read each source's terms again, check the Adzuna label against Adzuna's current logo rules, and add a privacy notice page.

## Open Nana

Nana says it is not open yet until the site has a Google sign-in client. The client ID is public. No client secret is needed, so never put one in the repo.

1. In [Google Cloud](https://console.cloud.google.com/auth/clients), in a project of your own, make an OAuth client of the type **Web application**.
2. Under **Authorized JavaScript origins** add the site's address, for example `https://job-finder.<your-subdomain>.workers.dev`. No redirect address is needed.
3. Put the client ID in `GOOGLE_CLIENT_ID` in `wrangler.jsonc` and deploy.

To close Nana again, set `NANA` to anything but `on`. Find jobs carries on.

## Use your own AI

The browser calls the model directly with the OpenAI-compatible `/v1/chat/completions` API. Open **AI settings** on the site, pick a provider, and press **Test connection**: it checks the server, a plain chat and JSON output, and says which step failed.

| Provider in the list | Kind | Filled in for you |
|---|---|---|
| Google Gemini (AI Studio key) | Cloud, needs a key | Address, Flash model |
| OpenAI, OpenRouter, Groq | Cloud, needs a key | Address, a small model |
| Claude (Anthropic key) | Cloud, needs a key | Address, `claude-opus-5-6` |
| llamafile or llama.cpp server | On this device | `127.0.0.1:8080`; the loaded model is found by the test |
| LM Studio | On this device | `127.0.0.1:1234`; the loaded model is found by the test |
| Ollama | On this device | `localhost:11434`, `llama3.1:8b` |
| Other | Either; the address decides | Nothing: type the base URL |

The list always shows all of them, and picking one switches between **My API key** and **A model on this computer** by itself. The base URL and model stay editable. A key belongs to one server: changing the provider, or the server in the base URL, removes it from the form.

A local model must run on the **same device as the browser**. On a phone, `127.0.0.1` is the phone, so it cannot reach a model on your computer; use an API key there.

**Google Gemini.** Choose **Google Gemini**, paste the key from [Google AI Studio](https://aistudio.google.com/apikey), test, save. The preset holds Google's OpenAI-compatible address and a Flash model; if your key does not offer that model, the test picks the newest Flash it does offer. With a free key, [Google's terms](https://ai.google.dev/gemini-api/terms) allow it to use what is sent to improve its products and let people read it, and ask you not to send personal information. The page takes email addresses and phone numbers out of the resume text before any cloud call; names and employers stay in.

Gemini is asked for low thinking, because the questions are short, and gets no `temperature`, which Google calls deprecated for Gemini 3 and later. Google's forum has many reports of `gemini-3.8-flash` staying silent or answering 503 while it is overloaded. When that happens the page names another model from your own list, `gemini-3.6-flash` first; set it as **Model** and test again.

**Claude.** Choose **Claude (Anthropic key)** and paste a key from the [Claude Console](https://platform.claude.com/settings/keys); a Claude.ai plan does not include one. `src/web/claude.ts` calls Claude through Anthropic's own SDK, because its OpenAI-compatible address is meant only for trying models out. The SDK loads only when a Claude key is used. `claude-opus-5-6` is the preset; `claude-haiku-5-5` costs far less. Set a spending limit in the Console.

**llamafile or llama.cpp.** Start the server, wait until it says it is listening, then choose **llamafile or llama.cpp server**:

```powershell
.\llamafile.exe --server --model your-model.gguf --port 8080 -c 8192 -np 1 --cors-origins "https://<your-worker>.workers.dev"
```

| Option | Why |
|---|---|
| `--port 8080` | Matches the preset. Newer versions default to 9931; whatever you use, the base URL must match |
| `-c 8192 -np 1` | One request at a time with 8,192 tokens of room. With 4,096 a long resume plus a thinking model's notes may not fit. Use more only if memory allows |
| `--cors-origins` | Only your site can use the model. Without it any website you open can. If your version refuses the option, leave it out and close the server when you finish |
| `--api-key <secret>` | Optional. Put the same value in the API key field |

The client streams answers, so a slow one shows its progress. It gives up when a cloud model says nothing for 90 seconds, or needs more than 5 minutes in all, and asks a busy provider (503) three times. For local models it waits up to 15 minutes, caps llama.cpp thinking at 1,024 tokens, drops `<think>` text, trims the resume to fit the context, and sends 10 jobs in batches of 5 for re-ranking.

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

## Go with AI

The second button opens [Nana](nana/) at `/nana/?find` on this same site. `src/web/go-with-ai.ts` first checks that an AI is set up, that the search choices are complete and that Nana is open, and saves the profile in this browser. Nana reads it there, searches at once and works through the jobs the person approves. Every AI call goes from the browser straight to the provider or the local model. `src/web/run-limit.ts` holds the limit of AI tokens for one run (150,000 unless changed) and the count so far. The count is the provider's own where it gives one, and otherwise an estimate.

## The browser extension

`src/extension/` fills application forms in the visitor's own Chrome or Edge. The build makes `dist/extension` (to load by hand) and `nana-extension.zip` (the download in Nana).

| File | Does |
|---|---|
| `nana-page.ts` | Carries messages between Nana's page and the extension |
| `background.ts` | Opens the form's tab, remembers which tab belongs to which job, and answers the button in the toolbar |
| `form-page.ts`, `form-dom.ts`, `bar.ts` | Reads the form, fills it, checks each field, and shows a bar that says what is going on |
| `form-any.ts` | Finds the questions on a form that has no layout of its own here |

There are two ways to a form:

- **Greenhouse, Lever and Ashby:** Nana knows the form's address, opens it and fills it in.
- **Any other site** (Himalayas, Workday, iCIMS, a company's own page): the person opens the posting from Nana, signs in if the site asks, goes to the form, and presses **Nana form filler** in the toolbar. On a form with several pages they press it on each one. When a followed link ends on Greenhouse, Lever or Ashby, also inside a company's page, a bar asks first whether it is the right job.

The extension has no access to other sites until its button is pressed, and then only to that one page (`activeTab`). It leaves sign-in and sign-up forms, search boxes, tick boxes, and ID and bank numbers alone, and never writes over what is in a field already. It stays off LinkedIn and Naukri, because they forbid tools on their pages (`byHandSite` in `src/agents/form-text.ts`).

It holds no answers. Nana's page decides each one (`src/agents/form.ts`), asks the person about the rest, and may suggest answers from the resume (`src/agents/form-answers.ts`). It never presses Submit and never ticks a consent box. For your own copy of the site, build with `NANA_SITE=https://your-address`.

To load it: open `chrome://extensions` (Edge: `edge://extensions`), turn on **Developer mode**, press **Load unpacked** and choose the folder that has `manifest.json` in it: `dist/extension`, or the one that unzipping the download gives.

## A pasted job

**Paste a job** is for a posting on a site that Nana may not read by itself, like LinkedIn or Naukri. The person copies the posting and its link. `src/core/pasted.ts` guesses the title, company and place, which the person can change, leaves out what follows "Similar jobs", and scores the job in the browser with the same rules as every other. Nana never opens the link. `POST /api/nana/applications/pasted` stores the job for that person only, and it never enters the search. Pasting an opening that is in a list already leads to it.

## Emails to the hiring team

Once the resume for a job is approved, Nana looks for someone to write to and writes an email that waits for the person.

1. **Address** (`src/agents/contact.ts`): only one that the posting gives for applications. Otherwise Hunter.io, with the person's own key (`src/worker/nana/hunter.ts`), and only addresses it saw published. Nana never guesses one, says why it chose an address, and warns when it is not at the company's own domain.
2. **Text** (`src/agents/email.ts`): the AI writes only the middle, from the resume lines that fit the posting best. Each draft is checked: nothing the resume doesn't show, no sentence that fits every company, and at least two things the job asks for. A bad draft goes back with the reason, 3 drafts and 5,000 tokens at most. Greeting, subject, link and signature come from code.
3. **Sending** is the person's step. **Make a Gmail draft** talks to Gmail straight from the browser (`nana/src/app/gmail.ts`). **Download as an email file** makes an `.eml` with the resume attached, for any mail app.

Nana doesn't write to one address twice in 30 days unless the person asks.

**To switch Gmail on**, in the same Google Cloud project as the sign-in client: enable the **Gmail API**, and add the scope `https://www.googleapis.com/auth/gmail.compose` under **Google Auth Platform > Data Access**. Google calls this scope restricted. Until it has verified the app, people see a warning first, and at most 100 people can allow it. The email file works for everyone.

## How ingest works

`config/sources.json` becomes 112 **units**, 77 without an Adzuna key (one feed, one search, or one company board each). A cron trigger every 5 minutes runs the single most overdue unit whose secrets are set.

![One scheduled read of a job source](../docs/diagrams/finder-ingest.png)

<details>
<summary>Mermaid code: One scheduled read of a job source</summary>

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

</details>

A company's own board lists every open job, so a job that is missing there is closed. It leaves the index at the second good read without it (`closeMissing` in `src/worker/db.ts`), two to three days after the company took it down. An empty or failed read closes nothing. A feed such as Himalayas shows only its newest jobs, so there a job expires after 21 days unseen, as the diagram says. Just before Nana uses the person's AI for a job, it asks the board once more (`src/worker/listed.ts`).

To add a company, add one line to `companies` with its board slug (the part after `boards.greenhouse.io/`, `jobs.lever.co/` or `jobs.ashbyhq.com/`). A wrong slug shows as `gone` on `/api/sources` and never affects other units. The 65 companies shipped were found with web searches for employers that hire in India or remotely, and are read once a day; three of them have recorded responses in the tests.

## API

All responses are JSON with `Cache-Control: no-store`. Errors are `{ "error": "<plain sentence>", "detail"?: [...] }`.

| Method and path | Body | Returns |
|---|---|---|
| `POST /api/search` | `SearchRequest` (below), header `X-Turnstile-Token` when Turnstile is on | `{ matches: JobMatch[], candidates, repeats, sources: SourceStatus[] }`. 400 bad input, 403 bot check, 413 body over 64 KB, 429 over 20 searches a minute per IP |
| `GET /api/jobs/:id` | none | One `JobRecord`, or 404 when it has closed |
| `GET /api/sources` | none | Status of every unit: `ok`, `empty`, `blocked`, `gone`, `error`, `skipped`, `never` |
| `GET /api/config` | none | `{ turnstileSiteKey }` |
| `GET /api/health` | none | `{ ok, jobs, version }`; `version` is the deployed Worker version |
| `/api/nana/*` | A Google sign-in, kept in a cookie. Routes are listed in `src/worker/nana/routes.ts` | A person's own jobs, resume, answers and emails, and nobody else's |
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
| `missing_jobs` | Jobs that a company's board did not list at its last good read (`migrations/0006_missing_jobs.sql`) |
| `usage_daily` | D1 rows written per UTC day, so ingest stops before the free limit |

Find jobs stores nothing about visitors on the server. Nana keeps each signed-in person's data in its own tables:

| Table | Holds |
|---|---|
| `users`, `sessions` | Name, email address, Google's id, and a hash of the sign-in cookie |
| `applications`, `application_events` | A copy of each posting in a person's lists, found or pasted, its score and state, and every step it went through |
| `application_data` | What the job asks for, the tailored resume with up to five older versions, the filled form and the email, one row for each |
| `profiles`, `skill_answers`, `form_answers` | The resume as sorted text, and the person's answers |

### In the visitor's browser

| Key | Holds | Gone when |
|---|---|---|
| `localStorage` `jobfinder.saved` | Resume text, profile fields as typed, search choices | **Clear saved data** |
| `localStorage` `jobfinder.llm` | AI provider, address, model; the API key only if Remember is ticked | **Clear saved data**, or saving other settings |
| `localStorage` `jobfinder.hunter` | The person's own Hunter.io key | **Clear saved data**, or **Forget my Hunter.io key** in Nana |
| `sessionStorage` `jobfinder.llm.key` | The API key when Remember is not ticked | The tab closes |
| `localStorage` `jobfinder.run` | The limit of AI tokens for one Go with AI run, and how many it has used | **Clear saved data** |

Search results are not kept on the page; press **Find jobs** again after a refresh. Which jobs they were waits in the browser (`src/web/found.ts`) until Nana is opened, or at once when it is open in another tab: Nana puts all of them in To review, sorted by score, and never brings back a rejected one.

## Code map

| File | Responsibility |
|---|---|
| `src/core/types.ts` | Zod schemas and shared types |
| `src/core/skills.ts` | Skills dictionary (tech roles), used on resumes and job descriptions alike |
| `src/core/classify.ts` | Location text to work mode, countries, India / International |
| `src/core/scope.ts` | The checkbox rule |
| `src/core/score.ts` | Deterministic score and ranking |
| `src/core/work.ts` | What kind of work a title names, so shared skills alone do not make a match |
| `src/core/dedupe.ts` | One card per opening, whatever number of places list it |
| `src/core/profile.ts` | Rule-based resume to profile |
| `src/core/text.ts` | HTML to text, canonical URLs, hashing, required years, title words |
| `src/sources/*` | One adapter per source, polite HTTP client, normalization |
| `scripts/check-live.mjs` | After a deploy, waits until the live site serves the new version |
| `src/worker/index.ts` | Routes, rate limit, Turnstile, admin auth, cron entry |
| `src/worker/search.ts` | Scope rule as SQL, FTS query, ranking |
| `src/worker/ingest.ts`, `units.ts`, `db.ts` | Scheduled ingest and all SQL |
| `src/worker/schema.ts` | Creates the tables on a new database; safe to repeat |
| `src/web/main.ts` | The page (plain TypeScript; untrusted text only via `textContent`) |
| `src/web/look.css`, `fonts/` | What every page shares, Nana included: colours for light and dark, the header, the buttons and the Figtree lettering, served from this site |
| `src/web/llm.ts`, `ai.ts` | Provider presets, OpenAI-compatible client, connection test, profile extraction, re-rank |
| `src/web/claude.ts`, `provider.ts` | Claude through Anthropic's SDK, and the choice between the two clients |
| `src/worker/nana/*` | Nana's API: Google sign-in, one person's data, Hunter.io |
| `src/agents/*` | Nana's rules and AI steps, with no page or server in them |
| `nana/src/app/*` | Nana's screen (Angular) |
| `src/extension/*` | The browser extension |
| `scripts/local.mjs` | Runs the site on a computer for testing (`start-nana.bat`) |
| `src/web/go-with-ai.ts`, `run-limit.ts` | The Go with AI button, and the limit of AI tokens it shares with Nana |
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
| D1 rows written per day | 100,000 | Writes only changed jobs; stops ingest at `DAILY_WRITE_BUDGET` (60,000), so that enough stays for what people do in Nana |
| D1 rows read per day | 5,000,000 | Searches read through indexes and FTS |

On the free plan, a large feed page can occasionally run past 10 ms of CPU; Cloudflare allows some overrun but stops a Worker that does it often. If `/api/sources` shows repeated errors, the Workers Paid plan ($5 a month minimum) raises CPU to 30 seconds per run.

Adzuna's free request allowance is set per account and was not visible without a key; 35 Adzuna units every 6 hours make about 140 calls a day. Lower `countries`, `queries` or `everyMinutes` if your account allows fewer.

## Testing

```bash
npm test             # vitest: everything below
npm run test:nana    # Nana's screen (Angular)
npm run typecheck    # Worker, pages and extension
```

| Suite | What it proves |
|---|---|
| `test/classify.test.ts` | 24 real-looking location strings classify as expected |
| `test/core.test.ts` | Skills, text helpers, profile extraction, scoring, the checkbox rule |
| `test/pasted.test.ts` | What Nana takes from a posting copied from LinkedIn or Naukri, and what it leaves out |
| `test/sources.test.ts` | Each adapter against recorded responses (Nana's fixtures, plus a hand-written Adzuna one) |
| `test/worker.test.ts` | Ingest and every API route on a real local D1 with the real migration; the SQL scope rule returns exactly what `core/scope.ts` does for 32 box combinations |
| `test/schema.test.ts` | An empty database gets its tables on the first API call, and running the schema again is safe |
| `test/nana-*.test.ts` | Sign-in, and that a person can only ever see, change, download and delete their own data |
| `test/agents/*.test.ts` | Nana's rules: nothing invented gets through, budgets hold, and the results match the older Python agents on the same input |
| `test/extension/*.test.ts` | Reading and filling copies of real Greenhouse, Lever and Ashby forms and two made-up others, and never the Submit button |
| `test/web/*.test.ts` | The page and the guide in happy-dom: profile drafting, request body, safe rendering of hostile job text, saved data after a refresh, the AI client against faked replies |

Not covered by automated tests: real network calls to the job sources (they run only after deploy), PDF and DOCX parsing in a real browser, and real LLM providers or local servers.

## Known gaps

- The skills dictionary covers tech roles only; other professions get weaker matches.
- No saved searches yet.
- Nana was tested with stand-ins for the AI, Gmail and Hunter.io, and with copies of employers' forms.
- A rare role has no live fallback search yet; results come only from the index.
- Firefox and Safari behaviour with a local LLM is untested.
