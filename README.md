# JOB_Automation

**Job Finder** is a website that finds jobs from a resume. Upload a PDF, DOCX or TXT file, choose where and how you want to work, and get a ranked list that says why each job matched. Finding jobs needs no login, and never uploads your resume.

**Nana** is its assistant, at `/nana` on the same site. It takes the jobs you approve all the way: questions, a tailored resume, the employer's form, and an email to the hiring team. You sign in with Google, and you check, submit and send everything yourself.

| Folder | What it is | Built with |
|---|---|---|
| [`finder/`](finder/README.md) | The whole website: Job Finder, Nana and the browser extension | Cloudflare Workers + D1, TypeScript, Angular |
| [`Nana/`](Nana/README.md) | The older Nana that runs on one laptop. The website replaces it, and it goes away in the last step of [issue #17](https://github.com/Rupangshudutta/JOB_Automation/issues/17) | Python, NestJS, Angular, PostgreSQL |

## High level overview

> [!IMPORTANT]
> **One website, one screen to apply.** Blue boxes are folders of this repo. Green boxes are what happens to a job. Yellow boxes are the steps that wait for you: Nana never submits a form or sends an email.

![High level overview of JOB_Automation](docs/diagrams/overview.png)

<details>
<summary>Mermaid code: High level overview of JOB_Automation</summary>

```mermaid
flowchart TB
    subgraph site["finder/ : the website, on Cloudflare"]
        web["src/web/<br/>Find jobs: resume, profile,<br/>what to look for, AI settings"]
        nana["nana/<br/>Nana's screen, at /nana"]
        agents["src/agents/<br/>Nana's rules and AI steps,<br/>run in your browser"]
        ext["src/extension/<br/>fills forms in<br/>Chrome and Edge"]
        worker["src/worker/<br/>search, sign-in, your data,<br/>reads job sites every 5 minutes"]
        core["src/core/ and src/sources/<br/>scoring rules, one reader<br/>per kind of job site"]
        db[("migrations/<br/>Cloudflare D1: jobs,<br/>and each person's own data")]
    end
    bat["start-nana.bat<br/>the same website on your<br/>computer, only for testing"]
    ci[".github/workflows/<br/>tests everything,<br/>then deploys finder/"]
    subgraph flow["What happens to a job in Nana"]
        review["You approve or reject.<br/>Refresh looks for new openings"]
        ask["You answer what your<br/>resume doesn't show"]
        tailor["Nana tailors the resume, aims for 98<br/>and never invents a fact"]
        okay["You approve the resume"]
        form["Nana fills the form<br/>in a new tab"]
        submit["You check it and<br/>press Submit"]
        mail["Nana finds an address in the posting<br/>or on Hunter.io, and writes an email"]
        send["You send it from Gmail<br/>or your mail app"]
    end
    web -- "Go with AI" --> nana
    nana --> agents
    nana --> ext
    web --> worker
    nana --> worker
    worker --> core
    worker --> db
    bat --> site
    ci --> site
    nana ==> review
    review --> ask --> tailor --> okay
    okay --> form --> submit
    okay --> mail --> send
    classDef folder fill:#e8f0fe,stroke:#1a56b0,color:#0b2a5b
    classDef step fill:#e6f4ea,stroke:#137333,color:#0b3d1c
    classDef you fill:#fff4d6,stroke:#a86400,color:#4a2800
    class web,nana,agents,ext,worker,core,db,bat,ci folder
    class tailor,form,mail step
    class review,ask,okay,submit,send you
    style site fill:#f8fafd,stroke:#5f6368
    style flow fill:#fbfdf9,stroke:#5f6368
```

</details>

Every diagram in this repo is a picture: tap it to open it large and zoom in.

**Status (Dec 26, 2026):** Job Finder is live on Cloudflare. Nana is built and opens there once the site has a Google sign-in client ([how](finder/README.md#open-nana)). Everything is tested in Chrome with stand-in AI servers and copies of real job forms, and not yet with a real employer's form, a real AI key, Gmail or Hunter.io.

## Contents

- [High level overview](#high-level-overview)
- [What Job Finder does](#what-job-finder-does)
- [Run it on your laptop](#run-it-on-your-laptop)
- [Deploy to Cloudflare](#deploy-to-cloudflare)
- [How it is built](#how-it-is-built)
- [One search, end to end](#one-search-end-to-end)
- [The checkboxes](#the-checkboxes)
- [How a job is scored](#how-a-job-is-scored)
- [Using your own AI](#using-your-own-ai)
- [Job sources](#job-sources)
- [Repository layout](#repository-layout)
- [Tests and CI](#tests-and-ci)
- [Known limits](#known-limits)

## What Job Finder does

1. **Reads your resume** in the browser and drafts a profile: headline, roles, skills and years. You check and edit it before anything is sent.
2. **Searches the way you choose:** by your profile (relevant jobs), by a job role name, or by a technical headline.
3. **Looks only where you tick:** India, International, Remote / WFH, Hybrid, Office. You can also limit how recently a job was posted.
4. **Ranks and explains:** each job shows its score, the skills that matched and the ones missing. **Apply** opens the original posting.
5. **Uses AI only if you want it:** your own API key (a Google AI Studio key is enough; Claude, OpenAI, OpenRouter and Groq work too), or a model on your own computer (llamafile, llama.cpp, LM Studio, Ollama). Everything works without AI.
6. **Go with AI** opens Nana at `/nana` on the same site, with the jobs that fit you best (needs a Google sign-in and an AI). You approve or reject each job. Nana asks about the skills it can't find in your resume, rewords your resume until it scores 98 of 100 or until nothing true is left to improve, and shows you every change. You can raise the score by answering about more skills, or ask for a change in your own words, and choose between the old and the new version. Then a small browser extension fills in the employer's form for you to check and submit, and an email to the hiring team waits as a Gmail draft or a file for you to send. Nana never submits or sends anything itself.

To see the matching rules in action, open the interactive guide at `/guide.html` on a running copy ([source](finder/src/web/guide.html)). It lets you try the checkboxes, the location rules and the score.

## Run it on your laptop

Only for testing: the live site needs nothing on your computer.

You need [Node.js](https://nodejs.org) 22.9 or newer. No Cloudflare account, Docker or Python is needed.

- **Windows:** double-click `start-nana.bat`.
- **Mac and Linux:** `cd finder && npm run local`.

It installs what is missing, builds the site, starts it with its own local database, and opens `http://localhost:8787`. In Nana you sign in as a tester with any name, so no Google client is needed. On the first start it reads 12 job sources, and **Refresh** in Nana asks more. To stop, close the window.

To add Adzuna, put `ADZUNA_APP_ID` and `ADZUNA_APP_KEY` in `finder/.dev.vars` (git ignores that file) and start again.

## Deploy to Cloudflare

Every push to `main` deploys Job Finder through GitHub Actions, after its checks pass. It needs two repository secrets, added once under **Settings** > **Secrets and variables** > **Actions**:

| Secret | Value |
|---|---|
| `CLOUDFLARE_API_TOKEN` | A token from Cloudflare's **Edit Cloudflare Workers** template |
| `CLOUDFLARE_ACCOUNT_ID` | The ID of the Cloudflare account that has `job-finder` |

The deploy job ends by asking the live site which version it runs, so a green check means the new version is live. To deploy again without a push, open **Actions** > **CI** > **Run workflow**. Step-by-step setup, undoing a deploy, and fixes for errors are in [`finder/README.md`](finder/README.md#deploy-to-cloudflare).

**Add the free Adzuna key for Indian office and hybrid jobs.** Without it, India results come mostly from remote listings and the few company boards in `sources.json`. Keys and a faster first fill are in [`finder/README.md`](finder/README.md#add-keys-all-optional).

## How it is built

![How Job Finder is built](docs/diagrams/finder-architecture.png)

<details>
<summary>Mermaid code: How Job Finder is built</summary>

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
    LOCAL["Visitor's local LLM<br/>llamafile, LM Studio, Ollama"]
    CLOUD["Visitor's cloud LLM<br/>own API key"]
    subgraph CF["Cloudflare"]
        ASSETS["Static assets<br/>index.html, guide.html"]
        API["Worker: /api/*<br/>rate limit, Turnstile, Zod"]
        CRON["Cron trigger<br/>every 5 min"]
        ING["Ingest<br/>one unit per tick"]
        D1[("D1 jobs index<br/>FTS5, source_state, usage")]
    end
    SRC["Job sources<br/>Greenhouse, Lever, Ashby,<br/>Himalayas, Remote OK, Adzuna,<br/>Arbeitnow, Jobicy"]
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

</details>

**The three rules that shape the design**

1. **Our server never gets the resume.** The page reads the file and drafts a profile on the visitor's device, and keeps its text, the profile and the search choices in that browser until they press **Clear saved data**. A cloud AI gets the text only if the visitor connects one and presses **Improve with AI**. Only the profile they reviewed (headline, roles, skills, years) is sent with a search, used for that request, and not stored.
2. **A deployed server cannot reach anyone's `localhost`.** So every LLM call, to a cloud key or a local model, is made by the visitor's browser, also when Nana does the asking. Our server never sees keys, and the site works fully with no LLM at all.
3. **Facts about a job are stored once; fit is computed per search.** The index holds where a job is and how it is worked. Whether it suits *you* is decided at search time from your profile.

## One search, end to end

![One search, end to end](docs/diagrams/finder-search.png)

<details>
<summary>Mermaid code: One search, end to end</summary>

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
    A->>A: score, drop repeats, sort
    A-->>B: top 30 with score breakdown and credits
    opt LLM configured
        B->>L: re-rank and explain top 30
        L-->>B: fit scores and reasons
    end
    B-->>U: results, where Apply opens the original posting
```

</details>

## The checkboxes

Remote and WFH describe the same fact, while India and International describe where you can be hired from, so the four ideas become two groups:

| Group | Boxes | A job matches when |
|---|---|---|
| Where | India, International | it is located in India or remote and open to India (India); located abroad or remote and open beyond India (International) |
| How | Remote / WFH, Hybrid, Office | its work mode is one of the ticked ones |

A job shows when it fits a ticked Where box **and** a ticked How box. Ticking nothing in a group means any. Jobs whose place or work mode the source does not state show only with **Include unclear locations**. A job that lists only a city counts as Office and is labelled "city listed, mode not stated". The rule lives in [`finder/src/core/scope.ts`](finder/src/core/scope.ts), and a test checks that the SQL version in [`finder/src/worker/search.ts`](finder/src/worker/search.ts) returns exactly the same jobs.

## How a job is scored

`score = 100 × (0.50 skills + 0.25 title + 0.15 seniority + 0.10 recency) × line of work`

| Part | How it is measured |
|---|---|
| Skills | Share of the job's skill weight you have (core skills weigh 2, generic ones like SQL 0.5). Covering a short list fully beats covering a long one by half. A job that names only one skill counts 60%, because one match says little. "Apex" counts only in a job that is about Salesforce, because it is also a trade fair, a company and an Oracle product. |
| Title | Word overlap between the job title and your wanted roles, after synonyms (Sr. SFDC Dev = Salesforce Developer). The word that names your field counts double the words every tech job shares, like developer. |
| Seniority | 1 when the job asks for at most your years, 0.6 within two more, 0.3 above that, 0.7 when it does not say. Capped at 0.3 for a senior title when you are junior, and at 0.4 for a junior title when you are senior. Senior jobs rank lower but are never hidden. |
| Recency | 1 within 3 days, 0.8 within 7, 0.5 within 30, 0.2 older, 0.4 when undated. |

**Line of work:** 1 for the kind of work you want, 0.75 for a near one (software, support, testing, data, product), 0.35 for another one. The job word in the title decides, never the product or team: "Software Engineer, Payroll" is software, "Sales Engineer" is sales. Without this, an account executive who uses Salesforce every day would score like a Salesforce developer. The kinds are in [`work.ts`](finder/src/core/work.ts). These jobs stay in the list; only Go with AI leaves out another line of work.

**Repeats:** the same opening from two sources, or from several cities, shows once, with the other places listed on it ([`dedupe.ts`](finder/src/core/dedupe.ts)).

With an LLM connected, the browser can re-rank the top 30 (the top 10 for a local model, which is slower) and add reasons. Jobs the model skips, or a model that fails, fall back to this score.

## Using your own AI

![Which AI is used](docs/diagrams/finder-ai-choice.png)

<details>
<summary>Mermaid code: Which AI is used</summary>

```mermaid
flowchart TB
    A{"AI setting"} -->|"No AI"| N["Rule-based profile<br/>+ deterministic score"]
    A -->|"My API key"| C["Browser calls the provider<br/>key stays in this browser"]
    A -->|"My local model"| L["Browser calls localhost<br/>needs CORS + Chrome permission"]
    C --> R["Profile extraction<br/>and re-rank the best jobs"]
    L --> R
    R -->|"invalid JSON twice or timeout"| N
```

</details>

| Option | Verdict | Why |
|---|---|---|
| No AI | Always on | Free, private, instant; the fallback for every failure |
| Browser calls your cloud key | Supported | Key never reaches our server; a strict Content Security Policy guards it |
| Browser calls your local model | Supported | Fully private; needs the model to allow the site's origin and Chrome's local network permission |
| Our server calls your key | Not built | We would hold other people's keys |
| Our server calls our own key | Not built | We would pay per visitor; possible later as a free tier |
| A local bridge app or a tunnel to your localhost | Not built | One more install to secure, or your model open to the internet |

**Google Gemini:** open AI settings, choose **My API key**, paste the key from [Google AI Studio](https://aistudio.google.com/apikey), press **Test connection**, then **Save**. No address, model name or project number is needed. With a free key, Google may use what you send to improve its products, so the page takes email addresses and phone numbers out first. A local model keeps everything on your computer.

**llamafile or llama.cpp:** start it with `--server --port 8080 -c 8192 -np 1`, choose **A model on this computer**, and press **Test connection**.

Other local servers in short: Ollama needs `OLLAMA_ORIGINS` set to the site's exact origin (never `*`, since Ollama has no login), LM Studio needs **Enable CORS** turned on, and Chrome 142 or later asks to allow local network access. Firefox and Safari have not been tested yet. Step-by-step commands are in the guide and in [`finder/README.md`](finder/README.md#use-your-own-ai).

## Job sources

| Source | Covers | Rule we follow | In Job Finder |
|---|---|---|---|
| Greenhouse, Lever, Ashby boards | Careers pages of 65 companies, India and abroad | Public JSON published for embedding | Yes |
| [Adzuna](https://developer.adzuna.com/docs/terms_of_service) | India and 15 more countries; `sources.json` starts with 7: India, UK, US, Singapore, Germany, Canada, Australia | Free display with an Adzuna label (at least 116 × 23 px) linking back, excerpts only, no login wall | Yes, with a key |
| [Himalayas](https://himalayas.app/api.md) | Remote, filtered by country | Show only on our own site, credit it, use its `applicationLink`, call it server-side | Yes |
| [Remote OK](https://www.remoteok.com/legal) | Remote | Link back | Yes |
| [Arbeitnow](https://www.arbeitnow.com/api/job-board-api) | Mostly Europe, office and remote | Free API without a key; link back | Yes |
| [Jobicy](https://jobicy.com/jobs-rss-feed) | Remote | Keep Jobicy as the source with its own job link, ask at most hourly | Yes |
| [We Work Remotely](https://weworkremotely.com/api-terms-and-guidelines), [Remotive](https://github.com/remotive-com/remote-jobs-api) | Remote | Terms forbid a public job search site | No |
| LinkedIn, Naukri, Indeed | Everything | Terms forbid scraping | Never scraped; results offer a LinkedIn search link the visitor opens, and **Paste a job** in Nana takes a posting the person copied |

Which feeds, searches and companies are read is set in [`finder/config/sources.json`](finder/config/sources.json). Each shipped entry is one small unit of work: 112 in all, or 77 without an Adzuna key. One runs every 5 minutes, so a new site needs about 6 hours to read them all once. In Nana, **Refresh** asks the ten that waited longest at once, each at most once an hour. The company addresses came from web searches; one that is wrong shows as `gone` on `/api/sources` and harms nothing else.

Terms were checked on Dec 23 to 25, 2026 and change over time; recheck before launch.

## Repository layout

```
start-nana.bat          runs the whole site on a Windows computer, for testing
finder/                 the website (TypeScript, Cloudflare)
  src/core/             shared by browser and Worker: types, skills, classify, score, scope, profile, text
  src/sources/          one adapter per job source + normalization
  src/worker/           API routes, D1 access, search, scheduled ingest
  src/web/              Find jobs, the interactive guide, LLM client, resume extraction, PDF and email files
  nana/                 Nana's screen (Angular)
  src/agents/           Nana's rules and AI steps: facts, questions, tailoring, scoring, forms, emails
  src/extension/        the Chrome and Edge extension that fills forms
  migrations/           D1 schema (the Worker applies the same SQL itself on first use)
  config/sources.json   which sources and companies ingest reads
  test/                 vitest: rules, sources, agents, extension, Worker on a real local D1, pages in happy-dom
Nana/                   the older laptop version (see Nana/README.md)
docs/diagrams/          a picture of every diagram in the docs
scripts/diagrams.mjs    draws those pictures from the Mermaid code
.github/workflows/      tests, then the deploy
```

## Tests and CI

```bash
cd finder
npm test             # rules, sources, agents, extension, Worker on a real local D1, pages
npm run test:nana    # Nana's screen (run `npm --prefix nana ci` once before)
npm run typecheck
```

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs these, plus a Cloudflare dry run and the older Nana's own tests, on every pull request. On `main` it then [deploys Job Finder](#deploy-to-cloudflare).

**Changing a diagram:** edit its Mermaid code in the `.md` file, run `node scripts/diagrams.mjs` in the repo's main folder, and commit the new pictures. CI fails when a picture is older than its code.

## Known limits

- The skills dictionary covers tech roles, so other professions get weaker matches.
- Results come only from the job list the site has already collected, so a rare role can come back empty.
- Adzuna and Remotive jobs show in Find jobs or not at all, never in Nana: their terms don't allow it behind a sign-in.
- The extension works on a computer only. It opens and fills Greenhouse, Lever and Ashby forms by itself. On other sites you open the form and press its button, and unusual fields can stay empty for you to fill. A form in a frame from another company's address can be out of its reach.
- LinkedIn and Naukri forbid tools on their pages, so there Nana gives you the answers to copy and the resume to attach.
- Until Google has verified the site, at most 100 people can connect Gmail. The email file works for everyone.
- The resume PDF prints ₹ as Rs, and has no Hindi or Bengali script.
- Local AI is untested in Firefox and Safari.
- On Cloudflare's free plan, a large feed can go over the 10 ms CPU limit. See [Limits and costs](finder/README.md#limits-and-costs).
