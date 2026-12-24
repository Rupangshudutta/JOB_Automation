# JOB_Automation

Two job-search tools that share one set of ideas: never invent a fact, credit every source, and keep the person in charge.

| Folder | What it is | Who it is for | Runs on |
|---|---|---|---|
| [`finder/`](finder/README.md) | **Job Finder**: a public website. Upload a resume, tick India / International and Remote / Hybrid / Office, get ranked, explained matches. Optional AI with your own API key or your own local LLM. | Anyone | Cloudflare Workers + D1 |
| [`Nana/`](Nana/README.md) | **Nana**: a personal, local-first assistant. Finds, scores and tracks jobs, tailors the resume truthfully, fills ATS forms (never submits), drafts HR emails. | One person, on their laptop | Python + NestJS + Angular + PostgreSQL |

An interactive guide to how Job Finder works (try the checkboxes, the location classifier and the score) lives at [`finder/src/web/guide.html`](finder/src/web/guide.html). Run `cd finder && npm install && npm run dev` and open `http://127.0.0.1:8787/guide.html`, or open `/guide.html` on the deployed site.

## Job Finder at a glance

```mermaid
flowchart TB
    subgraph Browser["Visitor's browser"]
        UP["Resume file<br/>PDF / DOCX / TXT"]
        EX["Text extraction<br/>pdf.js, mammoth"]
        PR["Profile draft<br/>rules, or LLM if set"]
        UI["Search form<br/>Where + How boxes"]
        RS["Results<br/>score, reasons, Apply"]
        LLM["LlmProvider<br/>OpenAI-compatible"]
    end
    LOCAL["Visitor's local LLM<br/>Ollama, LM Studio, llama.cpp"]
    CLOUD["Visitor's cloud LLM<br/>own API key"]
    subgraph CF["Cloudflare"]
        ASSETS["Static assets<br/>index.html, guide.html"]
        API["Worker: /api/*<br/>rate limit, Turnstile, Zod"]
        CRON["Cron trigger<br/>every 5 min"]
        ING["Ingest<br/>one unit per tick"]
        D1[("D1 jobs index<br/>FTS5, source_state, usage")]
    end
    SRC["Job sources<br/>Greenhouse, Lever, Ashby,<br/>Himalayas, Remote OK, Adzuna"]
    UP --> EX --> PR --> UI
    PR -. optional .-> LLM
    UI -->|"profile JSON + boxes"| API
    API -->|"SQL + full text"| D1
    API -->|"top matches"| RS
    RS -. "re-rank top 30" .-> LLM
    LLM -.-> LOCAL
    LLM -.-> CLOUD
    CRON --> ING --> SRC
    ING -->|"changed jobs only"| D1
    ASSETS --> Browser
```

**The three rules that shape the design**

1. **The resume never leaves the browser.** The page reads the file and drafts a profile on the visitor's device. Only the profile they reviewed (headline, roles, skills, years) is sent with a search, used for that request, and not stored.
2. **A deployed server cannot reach anyone's `localhost`.** So every LLM call, to a cloud key or a local model, is made by the visitor's browser. Our server never sees keys, and the site works fully with no LLM at all.
3. **Facts about a job are stored once; fit is computed per search.** The index holds where a job is and how it is worked. Whether it suits *you* is decided at search time from your profile.

## One search, end to end

```mermaid
sequenceDiagram
    autonumber
    participant U as Visitor
    participant B as Browser (Job Finder)
    participant L as LLM (local or cloud, optional)
    participant A as Worker API
    participant D as D1
    U->>B: drop resume PDF or DOCX
    B->>B: extract text in the browser
    alt LLM configured
        B->>L: resume text, ask for profile JSON
        L-->>B: CandidateProfile
    else no LLM
        B->>B: rule-based skills, titles and years
    end
    U->>B: edit profile, pick role and Where/How boxes
    B->>A: POST /api/search (profile JSON, boxes)
    A->>D: scope rule + full-text match on roles and skills
    D-->>A: up to 300 candidates
    A->>A: score, drop far-too-senior jobs, sort
    A-->>B: top 30 with score breakdown and credits
    opt LLM configured
        B->>L: re-rank and explain top 30
        L-->>B: fit scores and reasons
    end
    B-->>U: results; Apply opens the original posting
```

## The checkboxes

Remote and WFH describe the same fact, while India and International describe where you can be hired from, so the four ideas become two groups:

| Group | Boxes | A job matches when |
|---|---|---|
| Where | India, International | it is located in India or remote and open to India (India); located abroad or remote and open beyond India (International) |
| How | Remote / WFH, Hybrid, Office | its work mode is one of the ticked ones |

A job shows when it fits a ticked Where box **and** a ticked How box. Ticking nothing in a group means any. Jobs whose place or work mode the source does not state show only with **Include unclear locations**. A job that lists only a city counts as Office and is labelled "city listed, mode not stated". The rule lives in [`finder/src/core/scope.ts`](finder/src/core/scope.ts), and a test checks that the SQL version in [`finder/src/worker/search.ts`](finder/src/worker/search.ts) returns exactly the same jobs.

## How a job is scored

`score = 100 × (0.50 skills + 0.25 title + 0.15 seniority + 0.10 recency)`

| Part | How it is measured |
|---|---|
| Skills | Share of the job's skill weight you have (core skills weigh 2, generic ones like SQL 0.5). Covering a short list fully beats covering a long one by half. |
| Title | Word overlap between the job title and your wanted roles, after synonyms (Sr. SFDC Dev = Salesforce Developer). |
| Seniority | 1 when the job asks for at most your years, 0.5 within two more, 0.7 when it does not say. Jobs asking for more than two years beyond yours are hidden. |
| Recency | 1 within 3 days, 0.8 within 7, 0.5 within 30, 0.2 older, 0.4 when undated. |

With an LLM connected, the browser can re-rank the top 30 and add reasons. Jobs the model skips, or a model that fails, fall back to this score.

## Using your own AI

```mermaid
flowchart LR
    A{"AI setting"} -->|"No AI"| N["Rule-based profile<br/>+ deterministic score"]
    A -->|"My API key"| C["Browser calls the provider<br/>key stays in this browser"]
    A -->|"My local model"| L["Browser calls localhost<br/>needs CORS + Chrome permission"]
    C --> R["Profile extraction<br/>and re-rank top 30"]
    L --> R
    R -->|"invalid JSON twice or timeout"| N
```

| Option | Verdict | Why |
|---|---|---|
| No AI | Always on | Free, private, instant; the fallback for every failure |
| Browser calls your cloud key | Supported | Key never reaches our server; a strict Content Security Policy guards it |
| Browser calls your local model | Supported | Fully private; needs the model to allow the site's origin and Chrome's local network permission |
| Our server calls your key | Not built | We would hold other people's keys |
| Our server calls our own key | Not built | We would pay per visitor; possible later as a free tier |
| A local bridge app or a tunnel to your localhost | Not built | One more install to secure, or your model open to the internet |

Local setup in short: Ollama needs `OLLAMA_ORIGINS` set to the site's exact origin (never `*`, since Ollama has no login), LM Studio needs **Enable CORS** turned on, and Chrome 142 or later asks to allow local network access. Firefox and Safari have not been tested yet. Step-by-step commands are in the guide and in [`finder/README.md`](finder/README.md#use-your-own-ai).

## Job sources

| Source | Covers | Rule we follow | In Job Finder |
|---|---|---|---|
| Greenhouse, Lever, Ashby boards | Company careers pages, India and abroad | Public JSON published for embedding | Yes |
| [Adzuna](https://developer.adzuna.com/docs/terms_of_service) | India + 15 more countries | Free display with an Adzuna label (at least 116 × 23 px) linking back, excerpts only, no login wall | Yes, with a key |
| [Himalayas](https://himalayas.app/api.md) | Remote, filtered by country | Show only on our own site, credit it, use its `applicationLink`, call it server-side | Yes |
| [Remote OK](https://www.remoteok.com/legal) | Remote | Link back | Yes |
| [We Work Remotely](https://weworkremotely.com/api-terms-and-guidelines), [Remotive](https://github.com/remotive-com/remote-jobs-api) | Remote | Terms forbid a public job search site | No (Nana only) |
| LinkedIn, Naukri, Indeed | Everything | Terms forbid scraping | Never scraped; results offer a LinkedIn search link the visitor opens |

Terms were checked on Dec 23, 2026 and change over time; recheck before launch.

## Repository layout

```
finder/                 Job Finder (TypeScript, Cloudflare)
  src/core/             shared by browser and Worker: types, skills, classify, score, scope, profile, text
  src/sources/          one adapter per job source + normalization
  src/worker/           API routes, D1 access, search, scheduled ingest
  src/web/              the page, the interactive guide, LLM client, resume extraction
  migrations/           D1 schema
  config/sources.json   which sources and companies ingest reads
  test/                 vitest: core, sources, Worker on a real local D1, page and guide in happy-dom
Nana/                   the personal assistant (see Nana/README.md)
.github/workflows/      CI for both projects
```

## Development

```bash
cd finder
npm install
npm run dev                   # builds the page and runs the Worker at http://127.0.0.1:8787 (tables are created on first use)
npm test                      # 67 tests: core, sources, Worker + D1, page, guide
npm run typecheck
```

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs the Finder checks plus Nana's Python, Node and Angular suites on every pull request. Cloudflare deploys `finder/` on every push to `main` once the repo is connected to Workers Builds; see [Deploy to Cloudflare](finder/README.md#deploy-to-cloudflare).
