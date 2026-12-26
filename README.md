# JOB_Automation

**Job Finder** is a website that finds jobs from a resume. Upload a PDF, DOCX or TXT file, choose where and how you want to work, and get a ranked list that says why each job matched. Finding jobs needs no login, and never uploads your resume.

The repo also holds **Nana**, the earlier personal assistant that runs on one laptop.

| Folder | What it is | Who it is for | Runs on |
|---|---|---|---|
| [`finder/`](finder/README.md) | **Job Finder**, the public website | Anyone | Cloudflare Workers + D1 |
| [`Nana/`](Nana/README.md) | **Nana**: finds, scores and tracks jobs, tailors the resume truthfully, fills application forms (never submits), drafts HR emails | One person, on their laptop | Python + NestJS + Angular + PostgreSQL |

## High level overview

> [!IMPORTANT]
> **One website to search, one screen to apply.** Green boxes with solid lines work today. Orange boxes with dashed lines are **planned and not built yet**: Nana moves off the laptop, **Go with AI** opens it, and every job is reviewed, tailored, applied to and emailed from that one screen.

![High level overview of JOB_Automation](docs/diagrams/overview.png)

<details>
<summary>Mermaid code: High level overview of JOB_Automation</summary>

```mermaid
flowchart TB
    subgraph repo["JOB_Automation folders, working today"]
        subgraph finder["finder/ : the Job Finder website, live on Cloudflare"]
            fweb["src/web/<br/>resume, profile, what to look for,<br/>AI settings, Find jobs, Go with AI"]
            fworker["src/worker/<br/>search, and reads the job sites<br/>every 5 minutes"]
            fcore["src/core/ and src/sources/<br/>scoring rules,<br/>one reader per kind of job site"]
            fdb[("migrations/<br/>job list in Cloudflare D1")]
        end
        subgraph nana["Nana/ : the job assistant, on your laptop"]
            nstart["start-nana.bat and infra/<br/>start Nana, database in Docker"]
            nweb["apps/web/<br/>Nana's screen on port 4200:<br/>approve or reject jobs"]
            napi["apps/api/<br/>takes every request,<br/>puts work in the queue"]
            ndb[("db/migrations/<br/>PostgreSQL: jobs, answers,<br/>resumes, work queue")]
            nagents["agents/<br/>find and score jobs, tailor the resume,<br/>fill forms, look up HR emails"]
        end
        ci[".github/workflows/<br/>tests everything, deploys finder/"]
    end
    subgraph plan["PLANNED, NOT BUILT YET : Nana in the cloud, one screen for everything"]
        review["Nana opens with your matches<br/>Approve or reject each job<br/>Refresh looks for new openings"]
        ask["On an approved job, Nana asks<br/>what it needs for the resume"]
        tailor["Tailor the resume,<br/>refine until it scores above 97"]
        okay["You approve the resume"]
        form["Open the job in a new tab<br/>and fill the form"]
        submit["You check it and press Submit"]
        mail["Find an HR email in the posting,<br/>or else on Hunter.io"]
        send["Nana shows the draft,<br/>you send the email"]
    end
    fweb --> fworker
    fworker --> fdb
    fworker --> fcore
    nstart --> nweb
    nweb --> napi
    napi --> ndb
    ndb --> nagents
    fweb -- "Go with AI today" --> nana
    ci --> finder
    fweb -. "Go with AI, planned" .-> plan
    review -.-> ask
    ask -.-> tailor
    tailor -.-> okay
    okay -.-> form
    form -.-> submit
    okay -.-> mail
    mail -.-> send
    classDef live fill:#e6f4ea,stroke:#137333,color:#0b3d1c
    classDef next fill:#fff4e0,stroke:#b06000,color:#4a2800,stroke-dasharray:6 4
    class fweb,fworker,fcore,fdb,nstart,nweb,napi,ndb,nagents,ci live
    class review,ask,tailor,okay,form,submit,mail,send next
    style repo fill:#ffffff,stroke:#5f6368
    style finder fill:#f8fafd,stroke:#5f6368
    style nana fill:#f8fafd,stroke:#5f6368
    style plan fill:#fffaf0,stroke:#b06000,stroke-dasharray:6 4
```

</details>

Every diagram in this repo is a picture: tap it to open it large and zoom in. Nana is moving from the laptop onto this website, one small step at a time: [issue #17](https://github.com/Rupangshudutta/JOB_Automation/issues/17) has the steps. The diagrams still show the older Nana that runs on a laptop. **Go with AI** no longer uses it; it stays in `Nana/` until the last step removes it.

**Status (Dec 25, 2026):** Job Finder is live on Cloudflare, and its 233 tests and a deploy dry run pass in CI. The AI options and **Go with AI** are tested in Chromium against stand-in AI servers and stand-in job forms, not yet against a real key, llamafile or LM Studio, or a real employer's form. A real Adzuna key is untested too.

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
6. **Go with AI** opens Nana at `/nana` on the same site, with the jobs that fit you best (needs a Google sign-in and an AI). You approve or reject each job. Nana asks about the skills it can't find in your resume, rewords your resume until it scores 98 of 100 or until nothing true is left to improve, and shows you every change. Then a small browser extension fills in the employer's form for you to check and submit, and an email to the hiring team waits as a Gmail draft or a file for you to send. Nana never submits or sends anything itself.

To see the matching rules in action, open the interactive guide at `/guide.html` on a running copy ([source](finder/src/web/guide.html)). It lets you try the checkboxes, the location rules and the score.

## Run it on your laptop

You need Node.js 22.9 or newer. No Cloudflare account is needed.

```bash
cd finder
npm ci
echo "ADMIN_TOKEN=local-only" > .dev.vars    # git ignores this file
npm run dev
```

Open `http://127.0.0.1:8787` for the site and `http://127.0.0.1:8787/guide.html` for the guide. The local database and its tables create themselves.

**The job list starts empty**, because scheduled runs do not fire on a laptop. Fill it from a second terminal (on Windows, use `curl.exe`):

```bash
curl -X POST -H "Authorization: Bearer local-only" http://127.0.0.1:8787/api/admin/ingest
```

Each call reads the next entry that is due, and 77 entries need no key. A few calls are enough to try the site. `http://127.0.0.1:8787/api/sources` shows how each one went. To add Adzuna, put `ADZUNA_APP_ID` and `ADZUNA_APP_KEY` in `.dev.vars` and restart.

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
| Skills | Share of the job's skill weight you have (core skills weigh 2, generic ones like SQL 0.5). Covering a short list fully beats covering a long one by half. A job that names only one skill counts 60%, because one match says little. |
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
| LinkedIn, Naukri, Indeed | Everything | Terms forbid scraping | Never scraped; results offer a LinkedIn search link the visitor opens |

Which feeds, searches and companies are read is set in [`finder/config/sources.json`](finder/config/sources.json). Each shipped entry is one small unit of work: 112 in all, or 77 without an Adzuna key. One runs every 5 minutes, so a new site needs about 6 hours to read them all once. In Nana, **Refresh** asks the ten that waited longest at once, each at most once an hour. The company addresses came from web searches; one that is wrong shows as `gone` on `/api/sources` and harms nothing else.

Terms were checked on Dec 23 to 25, 2026 and change over time; recheck before launch.

## Repository layout

```
finder/                 Job Finder (TypeScript, Cloudflare)
  src/core/             shared by browser and Worker: types, skills, classify, score, scope, profile, text
  src/sources/          one adapter per job source + normalization
  src/worker/           API routes, D1 access, search, scheduled ingest
  src/web/              the page, the interactive guide, LLM client, resume extraction
  migrations/           D1 schema (the Worker applies the same SQL itself on first use)
  config/sources.json   which sources and companies ingest reads
  test/                 vitest: core, sources, schema, Worker on a real local D1, page and guide in happy-dom
Nana/                   the personal assistant (see Nana/README.md)
docs/diagrams/          a picture of every diagram in the docs
scripts/diagrams.mjs    draws those pictures from the Mermaid code
.github/workflows/      CI for both projects
```

## Tests and CI

```bash
cd finder
npm test             # 233 tests: core rules, sources, Worker on a real local D1, schema, page, AI client, guide
npm run typecheck
```

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs these, plus a Cloudflare dry run and Nana's Python, Node and Angular tests, on every pull request. On `main` it then [deploys Job Finder](#deploy-to-cloudflare).

**Changing a diagram:** edit its Mermaid code in the `.md` file, run `node scripts/diagrams.mjs` in the repo's main folder, and commit the new pictures. CI fails when a picture is older than its code.

## Known limits

- The skills dictionary covers tech roles, so other professions get weaker matches.
- Results come only from the job list the site has already collected, so a rare role can come back empty.
- There are no accounts or saved searches. Adzuna's free licence does not cover listings behind a login.
- Local AI is untested in Firefox and Safari.
- On Cloudflare's free plan, a large feed can go over the 10 ms CPU limit. See [Limits and costs](finder/README.md#limits-and-costs).
