# Nana

A local-first job search assistant: it finds jobs that match your resume, lets you review and approve them, tailors the resume truthfully, assists with applications, drafts HR emails, and prepares you for interviews.

**Status:** Phase 0 built (2026-11-06). Nana finds real jobs from Himalayas, Remote OK, We Work Remotely, Remotive and any company's Greenhouse, Lever or Ashby board. It filters them for India eligibility, seniority and required years, scores them against your skills, and serves a review screen (Angular) where you approve or reject them. LLM scoring is built but switched off until `uv run nana llm-check` passes against your model. 77 Python, 24 Node and 13 Angular tests pass, most of them against a real PostgreSQL.

- Run it and learn the code: [docs/PHASE0_WALKTHROUGH.md](docs/PHASE0_WALKTHROUGH.md)
- The full design, and why: [docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md)
- What we reused from job_search_agent: [docs/REVIEW_job_search_agent.md](docs/REVIEW_job_search_agent.md)

## Quick start

**Windows, one click:** double-click `start-nana.bat`. It stops anything left from an earlier run, starts PostgreSQL in Docker, runs migrations, opens the API, worker and web windows, and opens the review screen. `stop-nana.bat` stops them again (the database keeps running).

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
| `agents/` | Python worker (uv): queue, job finders (`scouts/`), filters and scoring (`pipeline/`), LLM client (`llm/`), CLI (`uv run nana --help`) |
| `apps/web/` | Angular 22 review screen: approve or reject jobs, filter by score and posting time, see why a job scored as it did |
| `apps/api/` | Node.js API (NestJS 12, TypeScript): migrations, scheduler, review list, approve and reject |
| `config/` | Your search profile (skills, weights, filters) and the facts-only profile summary the LLM reads |
| `contracts/` | `task-types.json`, the list of task types both languages agree on |
| `db/migrations/` | SQL schema, applied by `npm run migrate` |
| `infra/` | `docker-compose.yml` for PostgreSQL 16 |

Stack: Node.js (NestJS) API, Angular UI, PostgreSQL (data + task queue), Python agents and harness, local OpenAI-compatible LLM at `http://127.0.0.1:8080/v1`.

## Ground rules

- Naukri: alert emails only. Nana never opens, reads or fills anything on naukri.com.
- LinkedIn: alert emails plus logged-out Playwright public search. Nana never applies on LinkedIn; you do, with answers Nana prepares.
- HR emails go only to an address the job posting itself lists. No scraping or searching for emails.
- Each approval step has an autonomy level (manual, batch, auto with undo window, auto). By default Nana shortlists, tailors and answers known questions on its own, auto-submits only after 10 clean supervised runs per ATS, and sends HR emails as a one-tap daily batch.
- The resume tailor can only reuse facts from the master resume; a code validator checks this.
