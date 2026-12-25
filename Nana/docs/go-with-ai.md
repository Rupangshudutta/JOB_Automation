# Go with AI

One press on the [Job Finder](../../finder/README.md) site: find jobs, check the fit, tailor the resume and fill the application forms. **You press Submit yourself on each form.**

## Why you press Submit

Greenhouse, Lever and Ashby accept an application sent by code only with the *employer's* API key, and their public forms check for bots. Going around that check would break the sites' rules and could get your applications thrown out. So Nana fills each form in its own browser window and stops there.

## Use it

1. Get the newest code (`git pull`) and run `start-nana.bat`. It applies the new database migration, and the worker installs its new packages by itself. If you start things by hand: `npm run migrate` in `apps/api`, then `uv run nana worker` in `agents`.
2. On the same computer, open the Job Finder site. Choose your resume, check your profile, tick your boxes.
3. In **AI settings** choose a provider: Gemini, OpenAI, Claude, OpenRouter, Groq, or a model on this computer. Press **Test connection**, then **Save**.
4. Under **Limits for Go with AI** set how many applications, AI tokens and minutes one run may use.
5. Press **Go with AI**. When the browser asks to let the site reach your device or local network, choose Allow.
6. Open Nana's review screen (`http://127.0.0.1:4200`) to answer questions, check the forms, and mark what you submitted.

## What happens

```mermaid
sequenceDiagram
    autonumber
    participant S as Job Finder page
    participant A as Nana API (127.0.0.1:3000)
    participant D as PostgreSQL
    participant W as Nana worker
    participant L as Your AI
    participant F as Form in Nana's window
    S->>A: POST /api/runs (resume, profile, best jobs, limits, AI settings)
    A->>D: run, jobs and first task, in one transaction
    W->>L: copy the resume into facts (name and contacts removed)
    W->>W: check every line is in the resume, word for word
    loop one job at a time, until a limit is reached
        W->>W: already applied? asks for too many years?
        W->>L: score the fit (below 60 of 100 is skipped)
        W->>L: tailor the resume
        W->>W: truth checks: no new skill, number or claim
        W->>D: application + resume + form task, in one transaction
        W->>F: fill the form, or list the questions only you can answer
    end
    S->>A: GET /api/runs/:id every 3 seconds
```

**Code does what code can.** Searching, filtering, checking the AI's work, making the PDF and filling forms use no AI. The AI does three things: read the resume once, score each job, and reword the resume.

| When | What Nana does |
|---|---|
| The AI cannot copy the resume word for word, or the tailored one fails the truth checks | Uses your own PDF, unchanged |
| There is no AI answer about the fit | Skips the job. It never applies without a fit check |
| A form asks something new, or something sensitive (salary, notice period, visa) | Stops and asks you in the review screen |
| The job is not on Greenhouse, Lever or Ashby | Prepares the resume and leaves the application to you |
| The provider says "too many requests" | Waits 30 seconds, then longer, up to five tries |
| You press Stop | No new AI call and no new form. Nothing half-made is kept |

## The limits

- **Applications:** prepared ones, not skipped ones.
- **Tokens:** counted from what the provider reports, in `auto_runs.tokens_used`, and checked before each question. When a server does not report it, Nana estimates and the page says "about". One last answer can go over the limit; Claude's answers are capped so they cannot. Set a spending limit at your provider too: that is the safest cap on money.
- **Minutes:** for slow local models.

A 4,096-token local model can check the fit but has too little room to tailor, so your own PDF is used. Start llama.cpp or llamafile with `-c 8192 -np 1`, or more.

## Your data

| What | Where it is kept |
|---|---|
| Resume text, PDF and facts | `cv/site/` on your computer, git-ignored |
| AI key | `.run-llm.json`, git-ignored, only while a run works. Never in the database or the logs |
| Jobs, applications, runs | Your PostgreSQL |
| What your AI provider gets | The resume without your name, email, phone and links; the job descriptions; your profile |
| What the site's server gets | Only the profile, as in Find jobs. Never the resume or the key |

Only the sites in `NANA_SITE_ORIGINS` may call `/api/runs`. Any other website is refused. See `apps/api/src/runs/site-access.ts` for why that check exists.

## Where the code is

| File | Job |
|---|---|
| `finder/src/web/auto.ts`, `nana.ts` | The button, the run on the page, the calls to Nana |
| `apps/api/src/runs/` | Check and store a run, start and stop it, decide which sites may call |
| `agents/nana_agents/auto/run.py` | Limits, AI settings, how a run ends |
| `agents/nana_agents/auto/resume.py` | The resume given on the site, turned into checked facts |
| `agents/nana_agents/auto/steps.py` | One job, from fit check to queued form |
| `agents/nana_agents/llm/client.py` | One interface over OpenAI-compatible servers and Claude |
| `db/migrations/0006_auto_runs.sql` | `auto_runs`, `auto_run_jobs`, `applications.auto_run_id` |

Form filling, tailoring and the truth checks are Nana's existing agents, unchanged.
