# Nana

> [!NOTE]
> This is the older Nana that runs on one laptop. The new one is part of the website in [`finder/`](../finder/README.md), and this folder goes away once it has replaced it. To try the new one on your computer, use `start-nana.bat` in the **main** folder, not the one here.

A local-first, single-user job search assistant: it finds jobs that match your resume, lets you review and approve them, tailors the resume truthfully, fills application forms for you to submit, and drafts HR emails. Interview preparation is planned and not built yet.

Looking for the public website where anyone uploads a resume and gets matching jobs? That is [Job Finder](../finder/README.md), a separate Cloudflare app in this repo. The [repo README](../README.md) explains how the two relate.

**Status:** Phase 0 built (2026-11-06). Nana finds real jobs from Himalayas, Remote OK, We Work Remotely, Remotive and any company's Greenhouse, Lever or Ashby board. It filters them for India eligibility, seniority and required years, scores them against your skills, and serves a review screen (Angular) where you approve or reject them. Phases 2 to 4 (tailoring, form filling, HR outreach) were built on 2026-11-09 and are described below. LLM scoring is built but switched off until `uv run nana llm-check` passes against your model. The repo defines 207 Python, 49 Node and 23 Angular tests, most of them against a real PostgreSQL; the GitHub workflow in `.github/workflows/ci.yml` runs them on every pull request.

- Run it and learn the code: [docs/PHASE0_WALKTHROUGH.md](docs/PHASE0_WALKTHROUGH.md)
- The full design, and why: [docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md)
- What we reused from job_search_agent: [docs/REVIEW_job_search_agent.md](docs/REVIEW_job_search_agent.md)

## Prerequisites

- Python 3.11 or newer and [uv](https://docs.astral.sh/uv/)
- Node.js 22.9 or newer
- Docker (for PostgreSQL 16 with pgvector)
- Microsoft Edge, only for form filling
- Your resume at `Nana/cv/Resume.pdf`. The `cv/` folder is ignored by git. (A copy also sits at the repo root as `Resume.pdf`.)

All commands below run from the `Nana/` folder.

## Quick start

**Windows, one click:** double-click `start-nana.bat`. It stops anything left from an earlier run, starts PostgreSQL in Docker, runs migrations, opens the API, worker and web windows, and opens the review screen. `stop-nana.bat` stops them again (the database keeps running).

**Go with AI (built 2026-12-25, no longer used by the website, which now opens Nana online):** press one button on the Job Finder site and Nana takes the best matches, refines the resume you gave there for each one until it scores 98 of 100 (or as high as the truth allows), fills the forms and drafts an email to a hiring contact, within limits on applications, AI tokens and minutes. The site shows every job's state and asks you what Nana does not know. How it works, and what stays yours: [docs/go-with-ai.md](docs/go-with-ai.md).

**Phase 2, truthful tailoring (built 2026-11-09):** run `cd agents && uv run nana resume import` once (and again whenever `cv/Resume.pdf` changes). It turns your resume into `cv/resume_master.json`, checked word for word against the PDF. From then on, approving a job makes the worker tailor your resume for it: the LLM picks, orders and rewords bullets, and a code validator rejects any new skill, changed number, invented years, certification or SBQQ claim. Open the job in the Approved tab to see what changed, open the PDF (`output/resumes/`), and approve it or regenerate. Contact details never go to the LLM; they are added when the PDF is rendered on your laptop.

**Phase 4, HR outreach (built 2026-11-09):** when you approve a tailored resume, the worker looks for a contact email in that job's own posting text, never anywhere else. Privacy, accommodation, no-reply and "e.g." addresses are skipped, and addresses on free mail or another company's domain are flagged "unverified" and stay locked until you tick them. If there is a contact, the LLM drafts a short email (code checks it for invented claims and adds your signature); it appears in the **Outreach** tab. Nana never sends email: click "Open in Gmail" or "Open in mail app", attach the resume PDF, send, then "Mark as sent". Limits: 10 a day, never the same address twice in 30 days, one email when several approved jobs share an address.

**Phase 3, form filling (built 2026-11-09):** once a resume is approved, the job's panel shows **Fill the application form**. Nana can fill Greenhouse, Lever and Ashby forms. Most of your jobs link to Himalayas or Remote OK pages, which Nana can't fill. For those, open the posting, click Apply, and paste the form address it leads to. The worker opens the form in **its own Edge window** (a separate profile in `browser-profile/`, never your everyday browser) and reads every question:
- **From your fact store:** name, email, phone, LinkedIn, location, country, current company, and the approved resume PDF.
- **From answers you saved before:** reused when the question is exactly the same after normalizing.
- **Voluntary EEO questions:** "prefer not to say".
- **New, sensitive or out-of-date questions:** a required one is shown in the panel to answer first. Sensitive means salary, notice period, visa, relocation or EEO; out of date means saved more than 30 days ago. You choose whether to remember each answer for every company, for this company only, or not at all.

Dropdowns are only ever set to one of their own options. Consent boxes are never ticked. **Nana never clicks Submit.** It leaves the filled form open with a screenshot and a "check these yourself" list. You review it, submit it there, and click "I submitted it". The **Answers** tab lets you edit, forget or copy saved answers; use the copy button when you apply on LinkedIn or Naukri yourself.

After changing `config/search_profile.json` (skills, filters, `min_keyword_score`), apply it to the jobs already stored with `cd agents && uv run nana rescore` (add `--dry-run` to preview).

Step by step:

```bash
docker compose -f infra/docker-compose.yml up -d     # PostgreSQL on 127.0.0.1:5433
cp .env.example .env                                 # Windows: copy .env.example .env
cd apps/api && npm ci && npm run migrate && npm run dev        # terminal 1: API + scheduler
cd agents && uv sync && uv run nana worker                     # terminal 2: the worker
cd apps/web && npm ci && npm start                             # terminal 3: review screen at http://127.0.0.1:4200
curl "http://127.0.0.1:3000/api/jobs?limit=20"                # or: uv run nana jobs
```

## Layout

| Folder | What lives there |
|---|---|
| `agents/` | Python worker (uv): task queue and worker loop (`harness/`), job finders (`scouts/`), filters and scoring (`pipeline/`), LLM client (`llm/`), truthful resume tailoring (`tailoring/`), form filling (`apply/`), HR email drafts (`outreach/`), Go with AI runs (`auto/`), CLI (`uv run nana --help`) |
| `apps/web/` | Angular 22 review screen: approve or reject jobs, filter by score and posting time, see why a job scored as it did |
| `apps/api/` | Node.js API (NestJS 12, TypeScript): migrations (`scripts/migrate.mjs`), scheduler, review list, approve and reject, resume, apply and outreach endpoints |
| `config/` | Your search profile (skills, weights, filters) and the facts-only profile summary the LLM reads |
| `contracts/` | `task-types.json`, the list of task types both languages agree on |
| `db/migrations/` | SQL schema, applied by `npm run migrate` |
| `infra/` | `docker-compose.yml` for PostgreSQL 16 |
| `docs/` | System design, the Phase 0 walkthrough, and the review of job_search_agent |
| `start-nana.bat`, `stop-nana.bat` | One-click start and stop on Windows |

Stack: Node.js (NestJS) API, Angular UI, PostgreSQL (data + task queue), Python agents and harness, any OpenAI-compatible LLM: a local server (llama.cpp, LM Studio, Ollama, vLLM) at `NANA_LLM_BASE_URL`, default `http://127.0.0.1:8080/v1`, or a cloud provider with `NANA_LLM_API_KEY` set in `.env`. With `NANA_LLM_BASE_URL=https://api.anthropic.com` it uses Claude through Anthropic's own SDK.

Job sources today: Himalayas, Remote OK, We Work Remotely, Remotive and Greenhouse, Lever and Ashby company boards. Nana is for your own use; some of these feeds forbid republishing in a public site, which is why Job Finder uses a different set.

## Ground rules

- Naukri: alert emails only (the Gmail alert reader is planned, not built). Nana never opens, reads or fills anything on naukri.com.
- LinkedIn: alert emails plus logged-out public search are planned, not built. Nana never applies on LinkedIn; you do, with answers Nana prepares.
- HR emails go only to an address the job posting itself lists. No scraping or searching for emails.
- Today every step waits for you: you approve each job and each tailored resume, Nana never clicks Submit, and Nana never sends email. Per-step autonomy levels with earned autonomy (auto-submit after 10 clean supervised runs per ATS) are designed in [docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md) §2.6 but not built; there is no gate policy table yet.
- The resume tailor can only reuse facts from the master resume; a code validator checks this.
