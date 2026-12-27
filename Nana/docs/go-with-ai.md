# Go with AI

> **Out of date.** The website's **Go with AI** button now opens Nana online and no longer talks to this program. This page describes the older version, which stays here until the last step of [issue #17](https://github.com/Rupangshudutta/JOB_Automation/issues/17) removes it.

One press on the [Job Finder](../../finder/README.md) site: find jobs, refine your resume for each one, fill the application forms and draft an email to a hiring contact. The site shows the state of every job and asks you what Nana does not know. **You press Submit on each form and send each email yourself.**

## Why you press Submit

Greenhouse, Lever and Ashby accept an application sent by code only with the *employer's* API key, and their public forms check for bots. Going around that check would break the sites' rules and could get your applications thrown out. So Nana fills each form in its own browser window and stops there.

## Use it

1. Get the newest code (`git pull`) and run `start-nana.bat`. It applies the new database migration, and the worker installs its new packages by itself. If you start things by hand: `npm run migrate` in `apps/api`, then `uv run nana worker` in `agents`.
2. On the same computer, open the Job Finder site. Choose your resume, check your profile, tick your boxes.
3. In **AI settings** choose a provider: Gemini, OpenAI, Claude, OpenRouter, Groq, or a model on this computer. Press **Test connection**, then **Save**.
4. Under **Limits and email lookup for Go with AI** set how many applications, AI tokens and minutes one run may use. A [Hunter.io](https://hunter.io/api) key there is optional: it finds a hiring contact when the job posting names none.
5. Press **Go with AI**. When the browser asks to let the site reach your device or local network, choose Allow.
6. Answer on the site when a job asks you something, check each filled form in Nana's browser window, and press Submit there. Then press **I submitted this application** on the site.
7. Open a job's email, change what you like, and send it from your own account. The **email file** has the resume attached already: open it in Outlook and press Send. **Open in Gmail** fills in the text, but no website can attach a file in Gmail, so attach the downloaded resume yourself.

After a refresh, or on another day, the site picks up your last run and lists your earlier applications. Nana's own screen (`http://127.0.0.1:4200`) still shows everything too.

## What happens

![One Go with AI run](../../docs/diagrams/nana-go-with-ai.png)

<details>
<summary>Mermaid code: One Go with AI run</summary>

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
    loop one job at a time, best match first, until a limit is reached
        W->>L: what does this posting ask for?
        opt it asks for a skill the resume does not show
            W-->>S: "Have you used it?" You say yes or no, once ever per skill
        end
        loop until 98 of 100, or no better score in 2 rounds (8 rounds at most)
            W->>L: reword the resume, with what the last draft missed
            W->>W: truth checks: no new skill, number or claim. Then the score
        end
        W->>F: fill the form, or show the questions it asks on the site
        W->>L: draft the email to a hiring contact
    end
    S->>A: GET /api/runs/:id every 3 seconds
```

</details>

**Code does what code can.** Searching, filtering, checking the AI's work, making the PDF and filling forms use no AI. The AI does five things: read the resume once, list what each posting asks for, reword the resume, suggest answers to ordinary form questions, and write the email.

| When | What Nana does |
|---|---|
| The AI cannot copy the resume word for word, or the tailored one fails the truth checks | Uses your own PDF, unchanged |
| The posting asks for a skill your resume does not show | Asks you on the site. A yes goes on the resume, with your own words about it. A no is never added, and the job goes on with the best honest score |
| A form asks something new, or something sensitive (salary, notice period, visa) | Stops and asks you on the site. For ordinary questions the AI may suggest an answer; nothing is typed until you confirm it |
| The job is not on Greenhouse, Lever or Ashby | Prepares the resume and leaves the application to you |
| No hiring contact is found | Writes the email anyway and leaves the address empty for you |
| You answer after the run has ended | Opens the run again for that job, with your limits |
| The provider says "too many requests" | Waits 30 seconds, then longer, up to five tries |
| You press Stop | No new AI call and no new form. Nothing half-made is kept |

## The resume score

No employer's system publishes how it scores a resume, so the score is Nana's own measure of how well the resume covers one posting:

| Part | Points |
|---|---|
| The skills and terms the posting asks for (must-haves count double) | 65 |
| Those terms used in your experience, not only listed | 10 |
| The job's title on the resume | 10 |
| The sections such systems look for | 10 |
| Email and phone | 5 |

The aim is 98. It is reached only with true facts: when a posting asks for something you have not done, the site shows the highest honest score and what is missing. 98 here is not a promise about an employer's own system.

## Hiring contacts

First an address written in the posting itself. If there is none and you gave a Hunter.io key, Nana asks Hunter for that company, sending only the company's name, and uses only addresses Hunter saw published on a web page, never guessed ones. Nana never sends an email.

## The limits

- **Applications:** prepared ones, not skipped ones.
- **Tokens:** counted from what the provider reports, in `auto_runs.tokens_used`, and checked before each question. When a server does not report it, Nana estimates and the page says "about". One last answer can go over the limit; Claude's answers are capped so they cannot. Set a spending limit at your provider too: that is the safest cap on money.
- **Minutes:** for slow local models.

A 4,096-token local model has too little room to reword a resume, so your own PDF is used. Several rounds per job use more tokens than one, which is why the page starts at 150,000. Start llama.cpp or llamafile with `-c 8192 -np 1`, or more.

## Your data

| What | Where it is kept |
|---|---|
| Resume text, PDF and facts | `cv/site/` on your computer, git-ignored |
| AI key, and the Hunter key | `.run-llm.json`, git-ignored, only while a run works. Never in the database or the logs |
| Jobs, applications, runs, answers, skills you confirmed | Your PostgreSQL |
| What your AI provider gets | The resume without your name, email, phone and links; the job descriptions; your profile |
| What Hunter.io gets | The company's name, only when you gave a key |
| What the site's server gets | Only the profile, as in Find jobs. Never the resume or the key |

Only the sites in `NANA_SITE_ORIGINS` may call `/api/runs`. Any other website is refused. See `apps/api/src/runs/site-access.ts` for why that check exists.

## Where the code is

| File | Job |
|---|---|
| `finder/src/web/auto.ts`, `run-view.ts`, `nana.ts` | The button and the run, one card per job, the calls to Nana |
| `apps/api/src/runs/` | Check and store a run, start and stop it, decide which sites may call |
| `agents/nana_agents/auto/run.py` | Limits, AI settings, how a run ends |
| `agents/nana_agents/auto/resume.py` | The resume given on the site, turned into checked facts |
| `agents/nana_agents/auto/steps.py` | One job, from its keywords to the queued form and email |
| `agents/nana_agents/auto/confirmed.py` | The skills you said yes or no to |
| `agents/nana_agents/tailoring/ats.py`, `refine.py` | The score, and the refining rounds |
| `agents/nana_agents/apply/suggest.py` | Suggested answers for form questions |
| `agents/nana_agents/outreach/hunter.py`, `draft.py` | The hiring contact and the email |
| `apps/api/src/outreach/eml.ts` | The email file with the resume attached |
| `agents/nana_agents/llm/client.py` | One interface over OpenAI-compatible servers and Claude |
| `db/migrations/0006_auto_runs.sql`, `0007_go_with_ai_refine.sql` | `auto_runs`, `auto_run_jobs`, `confirmed_skills`, and what each job's card shows |

Form filling, tailoring, the email drafts and the truth checks are Nana's existing agents, extended.
