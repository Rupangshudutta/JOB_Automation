# Nana: Job Search Automation System Design

| | |
|---|---|
| Status | v0.6: **Phase 0 built** (2026-11-06). Python worker, queue, 5 remote job feeds + Greenhouse/Lever/Ashby boards, filters, keyword score, configurable LLM client; Node API with migrations, scheduler, review list and approve/reject. Run it and learn the code with [PHASE0_WALKTHROUGH.md](PHASE0_WALKTHROUGH.md). Where the build differs from this design, the section says "As built". Earlier: v0.5 HR email only from the posting; Naukri alert emails only; logged-out Playwright discovery; autonomy levels. |
| Date | 2026-11-06 |
| Owner | Rupangshu Dutta |
| Stack (chosen by owner) | Node.js API, Angular UI, PostgreSQL, Python agents + harness, local LLM at `http://127.0.0.1:8080` |
| Size (coder skill) | **L**: new system, schema, several services. Plan gate applies: implementation starts only after this design is approved. |

---

## 0. How to read this document

Each section follows the same pattern from your preferences: **what** we build, **why** it is built that way, and **what can go wrong**. Labels used:

- **Fact**: verified or well established platform behavior.
- **Inference**: my conclusion from the facts.
- **Assumption**: something I am assuming until you confirm it.
- **Recommendation**: my engineering judgment.
- **Unverified**: I could not check it from this environment (network to external sites is blocked here), so verify before relying on it.

About the ChatGPT links you shared: I could not open them. The environment I run in blocks outbound requests to `chatgpt.com`, and `/c/...` links are private conversations that only your logged-in account can see anyway. If something in them matters, paste the text into the thread and I will fold it in. Everything below is my own recommendation for what to use **right now**.

---

## 1. Goal (restated)

**What you asked for:** a set of AI agents, running on your local LLM, that

1. find jobs matching your resume from (a) company career pages (top, mid, small), (b) Naukri, (c) LinkedIn, plus (d) fresh remote openings (posted within about an hour) and (e) mass-hiring drives in your domain;
2. store the links and descriptions (Excel or PostgreSQL) and notify you;
3. let you review, remove and approve;
4. for approved jobs, tailor your CV to the job description for ATS keyword match;
5. open the application in a browser, fill forms from your resume, ask you when it does not know an answer, and **remember** that answer for next time;
6. email your resume to an HR/official address if the JD contains one;
7. give you the JD with likely questions and topics to study;
8. run mock interviews (HR, technical, managerial) shaped to the role.

**What I think you are really trying to achieve (Inference):**
- Spend your time on *deciding and preparing*, not on *searching and typing*.
- Learn how AI agents and an agent harness are built, from scratch, on a real problem.
- Do this without losing your LinkedIn/Naukri accounts or sending junk applications under your name.

That third point drives several decisions below, so I'm stating it up front.

---

## 2. The hard truths first (where I disagree with parts of the requirement)

### 2.1 Scraping and auto-applying on LinkedIn and Naukri: I don't think we should do it

**Fact:** LinkedIn's User Agreement prohibits scraping and using bots or automated methods to access the service, apply, or message. LinkedIn actively detects automation (browser fingerprinting, behavior patterns) and restricts or permanently bans accounts. Naukri's terms similarly prohibit automated access and crawling of its site. Neither offers a public job-search or apply API for individual job seekers.

**Inference:** a bot that logs in as you, searches, and clicks "Easy Apply" is the fastest way to lose the two accounts that matter most to your job search. It will also break every few weeks as they change their DOM and anti-bot checks, so it is fragile as well as risky.

**My recommendation:**

| Need | Your approach | My recommendation | Why |
|---|---|---|---|
| Find LinkedIn jobs | Scrape the site | Alert emails + logged-out Playwright public search + the optional Nana extension. Details in §6.2. | No account in any automated session, so nothing to ban. |
| Find Naukri jobs | Scrape the site | **Alert emails only.** Nana never opens, reads or fills anything on naukri.com (your decision, 2026-11-06). | Zero ban risk on Naukri. |
| Apply on LinkedIn / Naukri | Bot fills and submits | **You apply yourself.** Nana prepares the tailored resume and your stored answers in its own UI, ready to copy, and gives you the link. It doesn't touch either site. | You keep both accounts; Nana still removes most of the typing. |
| Apply on company career pages | Bot fills and submits | **Bot fills and submits once it has earned it** (§2.6) | ATS forms (Greenhouse, Lever, Ashby) are structured and stable. The first supervised runs catch wrong answers before they go out under your name. |

Trade-off: email ingestion gives you whatever LinkedIn/Naukri choose to alert you about, typically daily, not every job in real time. Paid aggregator APIs that include LinkedIn listings exist (e.g. JSearch on RapidAPI, which aggregates Google for Jobs) **[Unverified pricing and coverage]**; we can add one as a source adapter later if alerts are not enough.

### 2.2 "3 different agents for discovery" are not really agents

**Recommendation:** discovery should be **plain deterministic code** (source adapters), not LLM agents.

**Why (mental model):** an *agent* is an LLM that **decides what to do next** in a loop (pick a tool, look at the result, decide again). A *workflow* is code that runs fixed steps and calls the LLM only where judgment is needed. Fetching a Greenhouse JSON feed has no judgment in it: the URL, the parsing and the schedule are all known. Putting an LLM there makes it slower, non-deterministic, and harder to debug, for zero benefit. This is the same distinction Anthropic draws in "Building effective agents" (workflows vs agents): use the simplest pattern that works, and reach for autonomy only where the path genuinely cannot be scripted.

So in Nana:

| Component | Type | Why |
|---|---|---|
| Career-page scout, alert-email scout, remote scout, mass-hiring detector | **Workflow** (code) | Known steps. |
| Job matcher / scorer | **LLM call with structured output** | Judgment: "is this a fit and why?" |
| Resume tailor | **LLM call + validator** | Judgment on wording, but bounded by facts. |
| Form filler | **Agent** (true loop) | Every form is different; it must look, decide, act, re-check. |
| Interview prep, mock interviewer | **LLM conversation + tools** | Open-ended dialogue. |

You still get "different agents for different jobs", which is what you want to learn. They are just placed where they earn their cost.

### 2.3 There is no single "ATS score"

**Fact:** each ATS (Workday, Greenhouse, Taleo, iCIMS...) ranks or filters differently, and many do not score at all; recruiters search by keyword. Tools like Jobscan compute their own keyword-match percentage, which is a proxy.

**Recommendation:** Nana computes a transparent **keyword coverage** score (which required skills from the JD appear in the resume, and where), and shows you the gaps. It never adds a skill you don't have. See §7.

### 2.4 Mass emailing HR addresses

Sending your resume to every email address Nana can find would land your Gmail in spam filters and annoy recruiters. **Decision (2026-11-06, yours):** Nana only uses an address that the job posting itself lists. No scraping or searching for emails anywhere else. No email in the posting means no outreach for that job. Drafts go out as a one-tap daily batch, max 10 a day. See §9.

### 2.5 The local LLM is the main capacity limit

**Assumption:** port 8080 is a `llama.cpp` server (8080 is its default) exposing the OpenAI-compatible `/v1/chat/completions` endpoint. I could not reach it from here; your machine is not connected to this thread, and it listens on localhost anyway.

**Inference:** a local 7B–14B model on a laptop handles roughly one request at a time, at seconds to tens of seconds per call. Scoring 300 jobs a day is fine; running six agents in parallel is not. Small models are also weaker at long multi-step tool use. The design therefore:
- puts a **single LLM gateway** in front of the model with a concurrency limit (default 1–2) and a queue;
- prefers **structured JSON output** (JSON schema / grammar constrained) over free-form tool calling;
- keeps the LLM client **provider-agnostic** (base URL + model name in config), so you can point any one agent at a cloud model later without code changes.

**Question for you (matters for the design):** which model and size are you running, and with what context length? A JD plus resume plus instructions is about 3–6k tokens.

### 2.6 Less human approval: autonomy levels per gate (v0.3, after your review comment)

You asked for fewer approvals. Agreed: a system that asks you about everything isn't automation, it's a to-do list. The fix isn't to delete the gates. It's to make each gate a **setting**, so Nana only stops when it's unsure, and you raise the setting as it earns trust.

**The four levels (any gate can be set to any level):**

| Level | Behavior |
|---|---|
| `manual` | Waits for your explicit OK on each item. |
| `batch` | One tap approves the whole day's batch; you only open items you want to remove. |
| `auto_with_undo` | Nana acts automatically after a **delay window** (e.g. 2 hours). The digest says "Applying to these 6 at 14:00, tap to cancel". Silence means yes. |
| `auto` | Acts immediately and reports afterwards. |

**Defaults I recommend (fewer stops than v0.2):**

| Gate | Default | Auto-acts when | Still stops for you when |
|---|---|---|---|
| Job shortlist | `auto_with_undo` | score >= 80, all hard filters pass, not already applied | score 60–79 (review list), mass-hiring with unclear role |
| Tailored resume | `auto` | the code validator passes (no new facts, numbers and dates unchanged) | validator fails twice, or the summary line is new for this role family |
| Form answers | `auto` | answer comes from your profile or memory with high confidence and is not expired | new question, sensitive question (salary, notice, visa, relocation), low match confidence |
| Final Submit (Greenhouse/Lever/Ashby) | `manual` for your **first 10 per ATS**, then `auto_with_undo` | every field was filled from known answers, resume validated, no warnings | any field Nana guessed, captcha, unknown form layout |
| Final Submit (LinkedIn/Naukri) | not automated, fixed | never: you apply yourself with Nana's prepared answers | always (account-ban risk, §2.1) |
| HR email | `batch` | — | always shown as a daily batch, max 10, one tap to send all |

What this means day to day: you get **one digest a day** with three parts: "applied for you", "applying at 14:00 unless you cancel", and "needs you" (usually just new questions). Most days the "needs you" part should be short.

**Why the first 10 submits stay manual (Level 2):** an automatic Submit is irreversible, and it goes out under your name. The first applications on each ATS are where bugs show up (a dropdown mapped wrong, an old CTC reused). Ten supervised runs per ATS is the cheapest way to find those bugs before they cost you a real opportunity. After that, Nana promotes the gate automatically **only if you made zero corrections** on those 10; any correction resets the counter. This is called **earned autonomy**: trust comes from a measured track record, not from a setting you flip on day one.

**Why HR email stays batched, not automatic:** a cold email can't be recalled, a bad one can hurt your Gmail reputation, and email is the step where a small model's mistakes (wrong name, wrong company) are most visible. One tap a day is a small cost.

**How it's built:** a `gate_policies` table (`gate`, `level`, `undo_window_minutes`, `thresholds jsonb`, `promoted_at`) read by the Node state machine before every gated transition. An `auto_with_undo` action is just a task with `run_after = now() + window`. Cancelling deletes the queued task before it runs, so the undo uses the same queue from §5 with no extra machinery. Every automatic action writes `actor = 'agent'` in `application_events`, so you can always see what Nana did on its own.

---

## 3. Architecture overview

Everything runs **on your laptop**, because the LLM is local and the browser automation should use your own logged-in browser profile.

[![Nana architecture](../../docs/diagrams/nana-architecture.png)](../../docs/diagrams/nana-architecture.svg)

<details>
<summary>Mermaid code: Nana architecture</summary>

```mermaid
flowchart LR
    subgraph User["You"]
        UI["Angular UI<br/>review, approve, answer, practice"]
        TG["Telegram / Email<br/>notifications"]
    end

    subgraph Node["Node.js API (NestJS)"]
        API["REST API + auth"]
        SCHED["Scheduler<br/>enqueues tasks"]
        SM["Application state machine"]
        NOTIF["Notifier"]
        XLS["Excel export"]
    end

    DB[("PostgreSQL<br/>data + task queue")]

    subgraph Py["Python agent workers"]
        HARN["Harness<br/>task loop, retries, tracing"]
        SCOUT["Scouts<br/>career pages, alert emails, remote, mass hiring"]
        MATCH["Matcher"]
        TAILOR["Resume tailor"]
        APPLY["Form-filling agent<br/>Playwright"]
        OUT["Outreach drafter"]
        PREP["Interview prep + mock interviewer"]
        GW["LLM gateway<br/>OpenAI-compatible client"]
    end

    LLM["Local LLM<br/>127.0.0.1:8080"]
    EXT["Job sources<br/>ATS APIs, RSS, Gmail"]

    UI --> API
    API --> DB
    SCHED --> DB
    SM --> DB
    NOTIF --> TG
    XLS --> DB
    HARN --> DB
    HARN --> SCOUT
    HARN --> MATCH
    HARN --> TAILOR
    HARN --> APPLY
    HARN --> OUT
    HARN --> PREP
    SCOUT --> EXT
    MATCH --> GW
    TAILOR --> GW
    APPLY --> GW
    OUT --> GW
    PREP --> GW
    GW --> LLM
```

</details>

### 3.1 Who owns what (and why)

| Layer | Owns | Does not own |
|---|---|---|
| **Angular UI** | Showing data, collecting your decisions and answers. | Any business rule. |
| **Node.js API** | The **system of record**: validation, the application state machine, scheduling, notifications, Excel export. Every status change goes through it. | Talking to the LLM, browser automation. |
| **PostgreSQL** | Data **and** the task queue (see §5). | — |
| **Python workers** | Doing the work: fetching, scoring, writing, filling forms, interviewing. They read a task, do it, and write results back. | Deciding what is allowed next (that's the state machine). |

**Why split it this way (Level 2):** you picked Node for the backend and Python for AI. The risk with two languages is that business rules get duplicated and drift. The fix is a clear boundary: **Node decides, Python does.** Python workers never move an application from `approved` to `submitted` on their own; they report "form filled, waiting for submit" and the state machine decides. That gives one place to enforce the human-approval gates.

**Why NestJS for Node (Recommendation):** you already work in Angular. NestJS uses the same ideas (modules, decorators, dependency injection, services), so the mental model transfers. Trade-off: it is heavier than Fastify/Express. If you'd rather learn the bare mechanics, Fastify is the alternative; I'd still pick NestJS here for structure.

**Why no Redis/RabbitMQ (Recommendation):** one user, a few hundred tasks a day. PostgreSQL can be a reliable queue at this scale (§5). One fewer moving part to install, back up and debug.

---

## 4. The end-to-end flow

[![A day in Nana](../../docs/diagrams/nana-daily-flow.png)](../../docs/diagrams/nana-daily-flow.svg)

<details>
<summary>Mermaid code: A day in Nana</summary>

```mermaid
sequenceDiagram
    autonumber
    participant S as Scheduler (Node)
    participant Q as tasks table (Postgres)
    participant W as Python worker
    participant L as Local LLM
    participant N as Notifier (Node)
    participant U as You (Angular / Telegram)

    S->>Q: enqueue discover.* every 15–60 min
    W->>Q: claim task (SKIP LOCKED)
    W->>W: fetch, normalize, dedupe, hard filters
    W->>L: score fit (JSON schema output)
    L-->>W: score, reasons, missing skills
    W->>Q: save jobs + matches, mark task done
    S->>N: digest of new matches above threshold
    N->>U: "12 new matches" + link
    U->>N: approve 5, reject 7 (UI)
    N->>Q: enqueue tailor.resume for approved
    W->>L: tailor resume from fact store
    W->>Q: resume draft + validation report
    U->>Q: approve resume version
    Note over W,U: Phase 3: form-filling agent fills, asks you unknown questions, pauses before Submit
    U->>W: press Submit yourself
    W->>Q: application submitted, prep task enqueued
```

</details>

---

## 5. Task queue on PostgreSQL (how Node and Python talk)

Node writes rows into a `tasks` table; Python workers claim them. This is the contract between the two languages.

```sql
-- Claim one ready task atomically. Run by a Python worker in a loop.
UPDATE tasks
SET    status = 'running',
       locked_by = $1,
       locked_at = now(),
       attempts = attempts + 1
WHERE  id = (
    SELECT id
    FROM   tasks
    WHERE  status = 'queued'
      AND  run_after <= now()
      AND  type = ANY($2)
    ORDER  BY priority DESC, run_after
    LIMIT  1
    FOR UPDATE SKIP LOCKED
)
RETURNING id, type, payload;
```

**Line by line (Level 1):**
- `UPDATE tasks SET status = 'running' ...`: marks the task as taken so nobody else runs it.
- `locked_by = $1`: records which worker took it (`$1` is a parameter, e.g. `"scout-worker-1"`). Parameters, not string concatenation, so no SQL injection.
- `attempts = attempts + 1`: counts tries, so a task that keeps crashing stops after `max_attempts` instead of looping forever.
- `WHERE id = (SELECT ... LIMIT 1 ...)`: the inner query picks **one** candidate task.
- `status = 'queued' AND run_after <= now()`: only tasks that are waiting and due. `run_after` lets us schedule retries with back-off ("try again in 5 minutes").
- `type = ANY($2)`: a worker only claims task types it knows how to run (`$2` is an array like `{'discover.greenhouse','match.score'}`).
- `ORDER BY priority DESC, run_after`: urgent first, then oldest first.
- `FOR UPDATE`: locks the selected row until the transaction ends.
- `SKIP LOCKED`: **the key part.** If another worker already locked that row, skip it and take the next one instead of waiting. Two workers therefore never get the same task and never block each other.
- `RETURNING id, type, payload`: hands the claimed task back in the same round trip.

**Why this design (Level 2):** without `SKIP LOCKED`, two workers polling at the same moment could both read the same "queued" row and do the work twice (a race condition). Classic fixes are a separate broker (Redis, RabbitMQ). `SKIP LOCKED` (PostgreSQL 9.5+) gives the same guarantee inside the database you already have. It's the same technique libraries like `pg-boss` (Node) and `procrastinate` (Python) use.

**Failure modes we handle:**
- Worker crashes mid-task: a reaper job resets tasks stuck in `running` with `locked_at` older than a timeout back to `queued`.
- Task fails: `last_error` is stored, `run_after` is pushed out with exponential back-off, and after `max_attempts` the task goes to `dead` and shows in the UI.
- Duplicate enqueue (scheduler fires twice): `idempotency_key` is unique, so the second insert is ignored (`ON CONFLICT DO NOTHING`).
- **As built:** the key names a fixed time window per source (`discover.remoteok:2026-11-06T10:00:00.000Z`), and the scheduler also skips a source while its previous task is still queued or running, so a worker that was off for a day finds one task per source, not 48. The Python pipeline enqueues `score.llm` itself right after storing a promising job (one hop instead of a round trip through Node). A task that will retry goes back to `queued` with its `last_error`; there is no separate `failed` status.

**Payload contract:** each task type has a JSON Schema in `contracts/` used by both sides (Zod in Node, Pydantic in Python). That is how two languages agree on shape without sharing code.

---

## 6. Discovery (the scouts), MVP

All scouts produce the same normalized `JobPosting` shape, then share one pipeline:

[![From a job source to the review list](../../docs/diagrams/nana-discovery.png)](../../docs/diagrams/nana-discovery.svg)

<details>
<summary>Mermaid code: From a job source to the review list</summary>

```mermaid
flowchart TB
    A["Source adapter<br/>fetch raw"] --> B["Normalize<br/>to JobPosting"]
    B --> C{"Seen before?<br/>url_hash / dedupe_key"}
    C -- yes --> D["Update last_seen_at"]
    C -- no --> E["Hard filters<br/>location, years, keywords, blocklist"]
    E -- fail --> F["Store as filtered_out"]
    E -- pass --> G["LLM fit score<br/>JSON output"]
    G --> H["Store job + match"]
    H --> I{"score at or above<br/>the threshold?"}
    I -- yes --> J["Add to next digest"]
    I -- no --> K["Visible in UI under 'low fit'"]
```

</details>

### 6.1 Scout A: company career pages (top, mid, small companies)

**Fact:** most companies host careers on an Applicant Tracking System, and several expose **public, unauthenticated job-board JSON endpoints** meant for embedding listings:

| ATS | Public endpoint (shape) | Notes |
|---|---|---|
| Greenhouse | `boards-api.greenhouse.io/v1/boards/{token}/jobs?content=true` | Also exposes application questions per job, useful in Phase 3. |
| Lever | `api.lever.co/v0/postings/{company}?mode=json` | |
| Ashby | `api.ashbyhq.com/posting-api/job-board/{name}` | |
| SmartRecruiters | `api.smartrecruiters.com/v1/companies/{id}/postings` | |
| Workday | No official public API; career sites call an internal JSON endpoint | **Unofficial**, may change; lower priority. |
| Anything else | Many career pages embed `schema.org/JobPosting` JSON-LD (Google for Jobs requires it) | Generic fallback: fetch page, read JSON-LD, respect `robots.txt`. |

**[Unverified from here]** I couldn't call these endpoints from this environment; the shapes are from memory and must be confirmed in Phase 0.

**How companies get in:** a `companies` table you curate (name, domain, size band, ATS type, board slug). We seed it with a list of Salesforce-ecosystem employers (consultancies, ISVs, product companies) plus TypeScript/full-stack product companies. A helper detects the ATS from a careers URL so adding a company is one paste.

**Why this is the best source (Inference):** it's the original posting, it's legal to read, it's structured, and it's often earlier than job boards.

### 6.2 Scout B: LinkedIn and Naukri (v0.5)

> **Current state (2026-11-06):** **Naukri = alert emails only (B3)**, because you don't want any ban risk there, so Nana never opens, reads or fills anything on naukri.com. **LinkedIn = alert emails (B3) + logged-out Playwright public search (B4, §6.2.2)**, with the optional extension (B1) if you want it. Logged-in automation (B2) is dropped. The rest of this section is the history of how we got here.

You asked for Nana to find jobs using **your browser**. That's a good instinct: your browser is already logged in, has your search preferences, and sees exactly what you see. The real question is **who drives the browser**, because that's what decides the ban risk.

| Mode | Who navigates | What Nana does | Ban / ToS risk | Recommendation |
|---|---|---|---|---|
| **B1. Passive capture (browser extension)** | **You** browse LinkedIn search results as normal (Naukri removed in v0.5) | A small Chrome extension ("Nana Clipper") reads the job cards and job details already on the page and sends them to the local Nana API (`127.0.0.1`). It never clicks, scrolls or loads pages by itself. | **Low.** No automated requests; the site sees a normal human session. Still technically "extracting data", so not zero. This is how popular job trackers' "save job" extensions work. | **Recommended default** |
| **B2. Scheduled search in your browser (Playwright over your Chrome profile)** | **Nana** opens your saved searches on a schedule, scrolls, reads results | Playwright connects to a dedicated Chrome profile you logged into, visits 2–5 saved-search URLs a few times a day, slowly, reads results, stops. | **Medium to high.** This is automated access, which both sites' terms prohibit. LinkedIn in particular detects automation patterns and can restrict the account. Throttling lowers the odds but doesn't remove them. | Only if you explicitly accept the risk; off by default, with hard limits |
| **B3. Alert emails (Gmail, read-only)** | Nobody | Parses LinkedIn/Naukri alert emails | **None** | Keep as a free extra source alongside B1 |

**Recommendation (v0.2):** B1 + B3 for the MVP. Discovery on LinkedIn then costs you about 5 minutes a day of scrolling your saved searches; Nana captures, dedupes, scores and notifies everything you scrolled past, and the alert emails cover the days you don't browse.

**Superseded by §6.2.2 (B4, logged-out Playwright).** Original decision (2026-11-06): you chose B1 + B2 + B3 and accepted the account risk of B2. B1 and B3 ship in Phase 1; B2 ships at the end of Phase 1 ("1b"), once dedupe and scoring are proven on B1 data, so a B2 bug can't flood the review queue. B2 runs with these guardrails, which are part of the design, not optional:
- a **separate** Chrome profile used only by Nana, so a restriction never touches your daily browsing session;
- read-only: B2 never clicks Apply, Connect, Message or Follow;
- at most 5 search pages per site per run, 3 runs per day, random 20–60 s waits between page loads, only between 9:00 and 22:00;
- automatic stop and notification on any captcha, "unusual activity" page or login challenge; Nana never tries to solve or bypass one;
- a kill switch per site in the UI.

**How B1 works (Level 1):**
- **Chrome extension, Manifest V3:** a `content script` is JavaScript that the browser injects into pages matching a URL pattern (e.g. `https://www.linkedin.com/jobs/*`; naukri.com is deliberately **not** in the list). It can read the page's DOM, the HTML you see.
- **`MutationObserver`:** LinkedIn loads results dynamically as you scroll. A MutationObserver is a browser API that calls our function whenever new elements appear, so we capture cards as they load instead of polling.
- **Send to Nana:** the extension `POST`s each captured job to `http://127.0.0.1:3000/api/capture` with a per-install token, so only your extension can write to your Nana API.
- **Same pipeline:** captured jobs enter the normal pipeline in §6 (normalize, dedupe, filter, score), with `source = 'linkedin_capture'`.

**Why an extension rather than Playwright (Level 2):** an extension *rides along* with a real human session, while Playwright *replaces* the human. Sites detect the second, not the first. It's also more robust for you: when LinkedIn changes its HTML, only the extension's selectors break, and the failure is visible because captures drop to zero, which the System page flags.

**Failure modes:** selectors break after a site redesign (detected: zero captures in 24h while you browsed); duplicate captures from re-scrolling (handled: `url_hash`); partial job description on cards (handled: the extension also captures the detail pane when you open a job).

### 6.2.1 Alert emails (B3)

- You create saved searches with alerts on LinkedIn and Naukri (e.g. "Salesforce Developer", "Salesforce CPQ", "LWC", Kolkata / Bengaluru / Remote, 1–3 years).
- A Gmail filter labels those emails `nana/alerts`.
- Nana reads that label with the **Gmail API, read-only scope**, parses job title, company, location and link from each alert, then fetches the public job page **only** if it's not LinkedIn/Naukri (for those, the description is what the alert and the job page show you when *you* open it).
- **Edge case:** alert emails contain tracking redirect links. We store the canonical job id extracted from the URL to dedupe.

### 6.2.2 Logged-out Playwright browsing (v0.4, replaces logged-in B2)

You proposed: open the sites in a **fresh incognito-style Playwright context, not logged in**, let an AI search using your resume keywords, open each job, read the description, and save the link to the database. You also want to learn Playwright. This is better than logged-in B2, and it **replaces** it.

**Is it safe? Honest breakdown:**

| Risk | Logged in (old B2) | Logged out (B4) |
|---|---|---|
| Your LinkedIn/Naukri account restricted | **Real** | **None.** There's no account in the session to ban. |
| Your home IP gets rate-limited or shown captchas | Possible | **Possible.** This is the main remaining risk. A blocked IP can also annoy *your normal browsing* from the same Wi-Fi for a while. |
| Terms of service | Violated | **Still technically violated** on sites that forbid automated access (LinkedIn; Naukri is no longer browsed). Reading public pages slowly for personal use is low practical risk, but not zero. *Not legal advice.* |
| Data you can see | Full | **Less.** LinkedIn shows logged-out visitors a limited public job search and pushes a sign-in wall after a few pages. Some sites hide jobs entirely without login. |

**Inference:** logged-out B4 removes the risk that matters most (your accounts). What's left is "a site may slow you down or block you", which the guardrails handle.

**Per-site plan for the sites you listed** **[Unverified from here: access and bot protection change often; Phase 0 checks each one with a single manual run]**:

| Site | Best access method | Why |
|---|---|---|
| Himalayas | Public API / feed | An official feed exists; a browser adds nothing but fragility. |
| Remotive | Public API | Same. |
| Remote OK | Public API (attribution requested) | Same. |
| We Work Remotely | RSS per category | Same. |
| YC (ycombinator.com/jobs) | **Playwright, logged out** | Public listing pages; Work at a Startup itself needs login, so skip it. |
| Wellfound | **Playwright, logged out**, low priority | Strong bot protection and limited logged-out view; expect captchas. |
| Cutshort | **Playwright, logged out** | Public remote listings. |
| LinkedIn | **Playwright, logged out** (public job search) + alert emails | Guest search works for a page or two; alerts fill the gap. |
| Naukri | **Alert emails only. Not browsed.** | Your decision (2026-11-06): no ban risk on Naukri at all. |
| Company career pages | **Playwright** for pages without an ATS API | The best Playwright learning ground: varied layouts, fully public, no bot walls. |

**Recommendation:** use APIs wherever they exist and Playwright where they don't. Using a browser when there's an API is like screen-scraping your own database. You'll still get plenty of Playwright practice on six-plus sites.

**How the "search like a human" agent works:**
1. **Plan (LLM, once a day):** from your resume profile, generate search queries per site, e.g. `"Salesforce Developer" remote`, `LWC`, `Salesforce CPQ`. Stored in `search_queries`, which you can edit.
2. **Navigate (Playwright, deterministic):** build the search URL with the site's own query parameters, open it, wait for results, read the job cards. Code does this, not the LLM. Clicking is predictable, and a small local model is slow and unreliable at choosing where to click.
3. **Open each new job (Playwright):** visit the detail page and extract text, preferring `schema.org/JobPosting` JSON-LD when present.
4. **Judge (LLM):** score against your resume (§6.5) and save to `jobs` with the link.

**Guardrails (fixed in code):**
- a fresh browser context per run: no cookies, no login, nothing stored;
- per site: at most 3 result pages and 30 detail pages per run, 2 runs a day, random 15–45 s gaps;
- stop that site for 24 h on any captcha, sign-in wall or HTTP 429/403. Nana never tries to solve a captcha or disguise itself;
- obey `robots.txt` on sites that have no API;
- a real, honest user agent (normal Chromium), headed mode while you're learning, so you watch it work.

**What you'll learn here (Playwright concepts):** `browser.new_context()` (isolated sessions, the "incognito" you described), locators and auto-waiting, `page.wait_for_load_state()`, reading JSON-LD with `page.locator('script[type="application/ld+json"]')`, network interception to read a site's own JSON responses, tracing (`context.tracing`) to replay failures, and the selector-breakage problem that every scraper eventually hits.

### 6.3 Scout C: fresh remote openings (posted under about 1 hour)

| Source | Access | **[Unverified]** |
|---|---|---|
| Remotive | Public JSON API | |
| RemoteOK | Public JSON API (asks for attribution) | |
| We Work Remotely | RSS feeds per category | |
| Himalayas | Public JSON API | |
| Hacker News "Who is hiring" | Algolia HN API (monthly thread) | |

**Honest limitation:** "posted less than 1 hour ago" only works if the source gives a timestamp; many give a date only. Nana uses `posted_at` when it's precise and otherwise `first_seen_at` (when Nana first saw it), polled every 15 minutes. That catches new posts within about 15 minutes of them appearing in the feed, **but only while your laptop is awake** (see §12).

### 6.4 Mass-hiring detector

This isn't a source; it's an **analysis over data we already have**:
- the same company posting N or more relevant roles within 7 days, or
- keywords like "hiring drive", "walk-in", "bulk hiring", "multiple openings" in the title/description/alert emails.

Flagged jobs get a `mass_hiring` badge and higher digest priority. Inference: mass-hiring roles convert better for 1–3 years of experience, so this is a useful signal.

### 6.5 Matching and scoring

1. **Hard filters (code, no LLM):** location/remote, experience range parsed from JD, must-have keywords (Salesforce/Apex/LWC or TypeScript/Angular), company blocklist, already-applied.
2. **LLM fit score:** input = your structured profile (from the resume, see §7.1) + normalized JD. Output is forced to this JSON schema:

```json
{
  "score": 0,
  "role_family": "salesforce_dev | salesforce_cpq | fullstack_ts | other",
  "seniority_fit": "under | fit | over",
  "matched_skills": ["Apex", "LWC"],
  "missing_must_haves": ["Salesforce PD1 certification"],
  "reasons": ["..."],
  "red_flags": ["..."]
}
```

**Why structured output:** a free-text answer like "seems like a good fit!" can't be sorted, filtered or tested. A schema-constrained answer can be stored in columns, and we can measure the scorer: you approve/reject in the UI, and that becomes a labeled dataset to check whether the scorer agrees with you (Phase 6 evals).

### 6.6 Storage: PostgreSQL vs Excel

**Recommendation:** PostgreSQL is the source of truth. Excel is an **export** (one click, or attached to the daily digest), not a second database.

**Why:** if you edit an Excel file and the system also edits the database, you now have two sources of truth and a sync problem (which edit wins? what if a row was deleted?). Approving in the Angular UI writes straight to the DB. If you really want to approve in Excel, we can add a one-way **import** of an "approved" column later.

### 6.7 Notification

**Recommendation:** Telegram bot (you already built one for EMA Tracker, so the setup is familiar), plus an optional daily email digest. The message is short: counts, top 5 by score, a link to the review screen.

---

## 7. Resume tailoring that stays truthful (Phase 2)

### 7.1 The fact store

Your resume is converted once into structured JSON (`resume_master`) and you check it:

```json
{
  "experiences": [
    {
      "id": "selegic",
      "company": "Selegic India Pvt Ltd",
      "title": "Salesforce Developer",
      "start": "2025-09",
      "bullets": [
        {"id": "b1", "text": "...", "skills": ["Apex", "LWC", "CPQ pricing"]}
      ]
    }
  ],
  "skills": [{"name": "Apex", "evidence": ["b1", "b3"]}]
}
```

### 7.2 What the tailor may and may not do

| Allowed | Not allowed |
|---|---|
| Choose which bullets to include and their order | Add a skill, tool, certification or employer not in the fact store |
| Rephrase a bullet using the JD's terminology **for the same thing** (e.g. "pricing engine" to "CPQ pricing rules" if that's what it was) | Change numbers, dates, titles |
| Reorder the skills section by JD relevance | Claim Salesforce CPQ (SBQQ) package experience; your CPQ work is Selegic CPQ, a different product |
| Write a short summary line for the role | Hide gaps by inventing work |

### 7.3 The validator (code, not LLM)

After the LLM writes a draft, a deterministic check runs:
- every output bullet maps to a source bullet id;
- every skill named in the output exists in the fact store with evidence;
- numbers and dates match the source exactly;
- keyword coverage before/after is computed.

If any check fails, the draft is rejected and regenerated (max 2 tries), then shown to you as a **diff** against the master. You approve or edit. Only an approved version is used to apply.

**Why a validator (Level 2):** LLMs are good at wording and bad at guaranteeing they didn't invent something. You never trust the generator to police itself; you check its output with code that cannot hallucinate. This "generate, then verify deterministically" pattern is the single most reusable idea in this whole design.

Rendering: an HTML template to PDF (Playwright `page.pdf()`), single column, ATS-friendly, same style as your current resume.

---

## 8. Form-filling agent and answer memory (Phase 3)

### 8.1 Where it runs, and the submit gate

- **Playwright (Python)** drives a **headed** Chromium with a persistent profile directory on your laptop. You log in to sites yourself once; Nana never stores your passwords.
- Supported for auto-fill first: **Greenhouse, Lever, Ashby** (structured, predictable forms). Workday and custom portals later, case by case.
- **Final Submit follows the autonomy policy in §2.6:** manual for the first 10 applications per ATS, then automatic after an undo window, as long as every field came from known answers. Otherwise Nana fills everything, takes a screenshot, marks the application `ready_to_submit`, and you click Submit.
- LinkedIn/Naukri: **not automated.** You apply yourself; Nana prepares the resume and answers in its own UI (§2.1).

### 8.2 The agent loop

[![How a form is filled](../../docs/diagrams/nana-form-filling.png)](../../docs/diagrams/nana-form-filling.svg)

<details>
<summary>Mermaid code: How a form is filled</summary>

```mermaid
flowchart TD
    A["Open application URL"] --> B["Extract form fields<br/>label, type, options, required"]
    B --> C["For each field"]
    C --> D{"Profile has it?<br/>name, email, phone, links"}
    D -- yes --> F["Fill"]
    D -- no --> E{"Answer memory match?"}
    E -- "exact or high-similarity + same meaning" --> F
    E -- "sensitive or expired" --> G["Ask you"]
    E -- "no match" --> G
    G --> H["You answer in UI / Telegram"]
    H --> I["Save to answer memory"]
    I --> F
    F --> J{"More fields?"}
    J -- yes --> C
    J -- no --> K["Upload tailored resume, screenshot"]
    K --> L["Status: ready_to_submit<br/>you click Submit"]
```

</details>

The LLM's job inside this loop is narrow: map a field label to a known profile key or a stored question, and, for free-text questions ("Why do you want to work here?"), draft an answer that you approve.

### 8.3 Answer memory

Table `answers` (see §10). Matching order:
1. **Exact:** normalized question text hash (lowercased, punctuation and whitespace stripped).
2. **Semantic:** embedding similarity at or above a threshold (e.g. 0.90), then a cheap LLM check "do these two questions ask the same thing? yes/no", because "Notice period?" and "Are you serving notice?" are similar text with different answers.
3. Otherwise ask you.

Edge cases I'm designing for:
- **Answers that go stale:** current CTC, notice period, "currently employed?". These carry `expires_at` (e.g. 30 days) and are re-confirmed with you.
- **Sensitive answers:** salary expectation, relocation, visa, disability/diversity (EEO) questions. Flagged `sensitivity = high`; Nana proposes the stored answer but asks before using it. For voluntary EEO questions the default is "prefer not to say" unless you set otherwise.
- **Company-specific answers:** "Why Company X?" is stored with `scope_company_id` and never reused for another company.
- **Option mismatch:** stored answer "30 days" but the dropdown offers "15 / 30 / 60 / 90 days". The agent picks the exact option or asks; it never types into a select.

Embeddings: `pgvector` extension in PostgreSQL. **Assumption:** your llama.cpp build can serve `/v1/embeddings` (it needs the embeddings flag and ideally an embedding model). If not, step 2 is skipped in v1 and we rely on exact match plus asking you.

---

## 9. Outreach email (Phase 4)

### 9.1 The rule (your decision, 2026-11-06)

**Nana only emails an address that the job posting itself gives.** No scraping for emails, no searching the company website or LinkedIn, no email-finder services, no guessing patterns like `firstname.lastname@company.com`. If the posting has no contact email, Nana skips outreach for that job and the normal application still goes ahead.

Where Nana looks. These are all part of the posting, which is already stored in `jobs`, so nothing new is fetched:
1. the JD text (`jobs.description_md`), including `mailto:` links, which survive as text when the HTML is converted to Markdown;
2. the posting's own structured data, `schema.org/JobPosting` → `applicationContact.email`, when a career page provides it.

### 9.2 Checks on each address found

| Check | Why | If it fails |
|---|---|---|
| The **sentence** containing the address is about applying (resume, CV, apply, send, HR, recruiter, hiring, careers, talent) | JDs also list `privacy@`, `accommodations@` or "report fraud" addresses. Sending your resume there looks careless. | Dropped |
| Not a system mailbox (`noreply`, `no-reply`, `donotreply`, `notifications`) | Mail would bounce or vanish. | Dropped |
| The domain matches the company's domain | Fake job posts often use free email accounts (Gmail, Outlook). Some genuine small companies and consultancies do too. | Kept but **flagged "unverified domain"**. It appears unticked in the daily batch, so it's only sent if you tick it. |

### 9.3 How the finder works

```python
import re

OBFUSCATIONS = [
    (re.compile(r"\s*[\[({]\s*at\s*[\])}]\s*", re.I), "@"),
    (re.compile(r"\s*[\[({]\s*dot\s*[\])}]\s*", re.I), "."),
]
EMAIL = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
SENTENCE_END = re.compile(r"[.!?](?=\s|$)|\n")
APPLY_WORDS = re.compile(r"\b(resume|cv|apply|application|send|hr|recruit\w*|hiring|careers?|talent)\b", re.I)
SKIP_WORDS = re.compile(r"\b(privacy|accommodations?|disabilit\w*|fraud|unsubscribe|support)\b", re.I)
SYSTEM_MAILBOXES = {"noreply", "no-reply", "donotreply", "notifications"}


def sentence_around(text: str, start: int, end: int) -> str:
    left = max((m.end() for m in SENTENCE_END.finditer(text, 0, start)), default=0)
    right_match = SENTENCE_END.search(text, end)
    right = right_match.start() if right_match else len(text)
    return text[left:right].strip()


def find_jd_contacts(jd_text: str) -> list[dict[str, str]]:
    text = jd_text
    for pattern, replacement in OBFUSCATIONS:
        text = pattern.sub(replacement, text)

    found: dict[str, dict[str, str]] = {}
    for match in EMAIL.finditer(text):
        email = match.group(0).lower()
        if email.split("@")[0] in SYSTEM_MAILBOXES:
            continue
        sentence = sentence_around(text, match.start(), match.end())
        if SKIP_WORDS.search(sentence) or not APPLY_WORDS.search(sentence):
            continue
        found.setdefault(email, {"email": email, "context": sentence})
    return list(found.values())
```

**Level 1, line by line:**
- `import re`: Python's regular-expression module. A regex is a pattern that matches text.
- `OBFUSCATIONS`: some JDs write `hr [at] acme [dot] com` to dodge spam bots. Each pair is *(pattern, replacement)*. `[\[({]` means "one of `[`, `(` or `{`", `\s*` means "any spaces", and `re.I` makes it case-insensitive, so `[AT]` also matches. Turning these back into `@` and `.` still only uses what the JD wrote.
- `EMAIL`: the address pattern. `\b` is a word boundary, `[A-Za-z0-9._%+-]+` is the part before `@`, `[A-Za-z0-9.-]+` is the domain, and `\.[A-Za-z]{2,}` is the ending (`.com`, `.in`, `.io`). It's a practical pattern, not the full email standard, which is fine for JDs.
- `SENTENCE_END`: a sentence ends at `.`, `!` or `?` **followed by a space or the end** (`(?=\s|$)` is a *lookahead*: it checks what comes next without consuming it), or at a newline. The lookahead matters: the dot in `acme.com` is followed by a letter, so it is not treated as a sentence end.
- `APPLY_WORDS` / `SKIP_WORDS`: `\b(...)\b` matches whole words only. Without `\b`, the word "through" would match `hr`.
- `SYSTEM_MAILBOXES` is a `set`, so `in` lookups are instant.
- `sentence_around(...)`: finds the last sentence end before the email (`max(..., default=0)` means "start of text if there's none") and the next one after it, then returns the text in between.
- `for pattern, replacement in OBFUSCATIONS:` *unpacks* each pair into two variables. `pattern.sub(replacement, text)` replaces every match.
- `EMAIL.finditer(text)` yields a match object per address, with `.group(0)` (the text) and `.start()` / `.end()` (its position).
- `.lower()`: so `Careers@Acme.com` and `careers@acme.com` count as one contact.
- `email.split("@")[0]`: the part before `@`, checked against system mailboxes.
- `if SKIP_WORDS.search(sentence) or not APPLY_WORDS.search(sentence): continue` skips the address if its sentence is about privacy or support, or isn't about applying. `continue` jumps to the next match.
- `found.setdefault(email, {...})` stores the first sighting only, so an address repeated in the JD is one contact. A `dict` keeps insertion order, so the result follows the JD's order.

**Level 2, why it's code and not the LLM:** a regex can only return characters that are actually in the JD. An LLM asked to "extract the HR email" can return a plausible address that isn't there (say `hr@acme.com` when the JD says `careers@acme.com`), and that mail goes to a stranger or bounces. So the invariant is: **the `To:` address is always copied from the `contacts` table, never from LLM output.** The LLM writes only the body.

**Why the sentence, not a fixed character window:** a window of ±150 characters around `jobs@acme.com` in "Send your CV to jobs@acme.com. For accommodations, contact access@acme.com." would see the word "accommodations" and wrongly drop the real hiring address. Sentence scope fixes that.

**Validation:** I ran this snippet against 10 sample JD lines: a plain address, an obfuscated one, privacy and accommodation addresses, `noreply`, an address with no hiring context, the "through" false positive, a duplicate, no email at all, and a Markdown `mailto:` link. All 10 passed. Real JDs will find new cases, so the Phase 4 test suite starts with these 10 plus real JDs from your database.

### 9.4 Sending

- `contacts` table: `id`, `job_id`, `company_id`, `email`, `found_in` (`jd_text` | `jsonld`), `sentence`, `domain_verified`, `created_at`, unique on (`job_id`, `email`).
- The LLM drafts a short email: role, 3 matching points from your resume, resume attached, JD link.
- Drafts go out as a **daily batch you approve with one tap** (§2.6). Unverified-domain drafts are unticked by default. Sent via Gmail API (send scope) from your account.
- Limits: max 10 per day, never the same address twice in 30 days. If several approved jobs share one address (common in mass hiring), Nana sends **one** email that lists all of them, instead of silently skipping the later ones. Everything is logged in `outreach_emails`.

**Why keep a gate here at all:** a sent email can't be recalled, and it goes out under your name. A one-tap daily batch keeps that check without slowing you down.

---

## 10. Interview prep and mock interviewer (Phase 5)

**Prep pack per application**
- Likely rounds, inferred from company size and role (e.g. a service company: online test, technical, managerial, HR; a product company: DSA screen, 2 technical, system/design, HR), shown as an **estimate**, not fact.
- A question set: role-specific (Apex governor limits, bulkification, trigger frameworks, LWC lifecycle, CPQ concepts, SOQL selectivity), behavioral (STAR from your real bullets), and company-specific.
- Topics to study with links. **The local LLM has no internet**, so this needs a search tool: either a search API (e.g. Brave Search API, **[Unverified pricing]**) or self-hosted SearXNG. The agent cites the URLs it used; we don't scrape Glassdoor/AmbitionBox (ToS again).

**Mock interviewer**
- A chat screen in Angular with personas: HR, Technical (Salesforce), Technical (full-stack TS), Hiring manager.
- Each persona has a rubric. After the session: a scorecard (per-answer feedback, what a strong answer would include), saved in `mock_sessions` so you can see progress.
- Voice later (whisper.cpp for speech-to-text) if you want it.

---

## 11. Data model

[![Nana database tables](../../docs/diagrams/nana-database.png)](../../docs/diagrams/nana-database.svg)

<details>
<summary>Mermaid code: Nana database tables</summary>

```mermaid
erDiagram
    COMPANIES ||--o{ JOBS : posts
    SOURCES ||--o{ JOBS : "found via"
    JOBS ||--o{ JOB_MATCHES : "scored as"
    JOBS ||--o| APPLICATIONS : "becomes"
    APPLICATIONS ||--o{ APPLICATION_EVENTS : "history"
    APPLICATIONS ||--o{ RESUME_VERSIONS : "uses"
    APPLICATIONS ||--o{ QUESTION_ASKS : "raised"
    ANSWERS ||--o{ QUESTION_ASKS : "answered by"
    JOBS ||--o{ CONTACTS : lists
    APPLICATIONS ||--o{ OUTREACH_EMAILS : sends
    CONTACTS ||--o{ OUTREACH_EMAILS : receives
    APPLICATIONS ||--o| INTERVIEW_PREP : has
    APPLICATIONS ||--o{ MOCK_SESSIONS : practices
    TASKS ||--o{ LLM_CALLS : traces

    COMPANIES {
        uuid id PK
        text name
        text domain
        text size_band
        text ats_type
        text ats_slug
    }
    JOBS {
        uuid id PK
        uuid company_id FK
        uuid source_id FK
        text canonical_url
        text url_hash UK
        text title
        text location
        text remote_type
        timestamptz posted_at
        timestamptz first_seen_at
        bool mass_hiring
    }
    JOB_MATCHES {
        uuid id PK
        uuid job_id FK
        int score
        jsonb result
        text model
    }
    APPLICATIONS {
        uuid id PK
        uuid job_id FK
        text status
        uuid resume_version_id FK
    }
    ANSWERS {
        uuid id PK
        text question_text
        text question_hash
        vector embedding
        text answer
        text sensitivity
        timestamptz expires_at
    }
    TASKS {
        uuid id PK
        text type
        jsonb payload
        text status
        text idempotency_key UK
    }
```

</details>

(Columns trimmed for readability; full DDL for the MVP tables is below. `SOURCES`, `CONTACTS`, `QUESTION_ASKS`, `RESUME_VERSIONS`, `OUTREACH_EMAILS`, `INTERVIEW_PREP`, `MOCK_SESSIONS`, `LLM_CALLS` and `NOTIFICATIONS` are defined in their phase.)

### 11.1 MVP DDL (Phase 1)

**As built (Phase 0):** the real schema is [`db/migrations/0001_init.sql`](../db/migrations/0001_init.sql). It differs from the sketch below in these ways:
- No `pgcrypto`: `gen_random_uuid()` is built into PostgreSQL 13 and later.
- `job_matches.scorer` instead of `model`, so the keyword score (`keyword-v1`) and the LLM score (`llm:<model>`) sit side by side.
- `jobs` also has `company_name` (feeds often have no company row), `duplicate_of` (cross-source duplicates are linked, not dropped) and `location_eligibility` (`eligible`, `ineligible`, `unknown`).
- `tasks.status` is `queued`, `running`, `done` or `dead` (no `failed`, see section 5).
- A new `source_state` table records each source's last run (`ok`, `empty`, `blocked`, `error`), so a blocked source never looks like a quiet day.
- `companies.ats_type` allows `greenhouse`, `lever` and `ashby` for now.

```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;  -- gen_random_uuid()

CREATE TABLE companies (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  domain      text UNIQUE,
  size_band   text CHECK (size_band IN ('large','mid','small','unknown')) DEFAULT 'unknown',
  ats_type    text,            -- greenhouse | lever | ashby | smartrecruiters | jsonld | null
  ats_slug    text,
  careers_url text,
  active      boolean NOT NULL DEFAULT true,
  last_crawled_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE jobs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid REFERENCES companies(id),
  source         text NOT NULL,          -- 'greenhouse', 'linkedin_alert', 'remotive', ...
  external_id    text,
  canonical_url  text NOT NULL,
  url_hash       text NOT NULL UNIQUE,   -- sha256 of canonical_url
  dedupe_key     text NOT NULL,          -- normalized company|title|location
  title          text NOT NULL,
  location       text,
  remote_type    text CHECK (remote_type IN ('remote','hybrid','onsite','unknown')) DEFAULT 'unknown',
  experience_min int,
  experience_max int,
  description_md text,
  posted_at      timestamptz,
  first_seen_at  timestamptz NOT NULL DEFAULT now(),
  last_seen_at   timestamptz NOT NULL DEFAULT now(),
  mass_hiring    boolean NOT NULL DEFAULT false,
  filtered_out   text,                   -- null = passed hard filters, else reason
  raw            jsonb NOT NULL
);
CREATE INDEX jobs_dedupe_idx ON jobs (dedupe_key);
CREATE INDEX jobs_first_seen_idx ON jobs (first_seen_at DESC);

CREATE TABLE job_matches (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id      uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  profile_version int NOT NULL,
  score       int NOT NULL CHECK (score BETWEEN 0 AND 100),
  result      jsonb NOT NULL,            -- the schema-validated LLM output
  model       text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id, profile_version)
);

CREATE TABLE applications (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id      uuid NOT NULL UNIQUE REFERENCES jobs(id),
  status      text NOT NULL DEFAULT 'pending_review',
  decided_at  timestamptz,
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE application_events (
  id             bigserial PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  from_status    text,
  to_status      text NOT NULL,
  actor          text NOT NULL CHECK (actor IN ('user','agent','system')),
  detail         jsonb,
  at             timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tasks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type            text NOT NULL,
  payload         jsonb NOT NULL,
  status          text NOT NULL DEFAULT 'queued'
                  CHECK (status IN ('queued','running','done','failed','dead')),
  priority        int  NOT NULL DEFAULT 0,
  run_after       timestamptz NOT NULL DEFAULT now(),
  attempts        int  NOT NULL DEFAULT 0,
  max_attempts    int  NOT NULL DEFAULT 5,
  locked_by       text,
  locked_at       timestamptz,
  last_error      text,
  idempotency_key text UNIQUE,
  created_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz
);
CREATE INDEX tasks_ready_idx ON tasks (priority DESC, run_after) WHERE status = 'queued';
```

Why some choices:
- `url_hash UNIQUE` plus a separate `dedupe_key`: the same job often appears via two sources with different URLs (company page and LinkedIn alert). The URL hash catches exact repeats cheaply; the dedupe key catches cross-source repeats, and a near-match is linked rather than silently dropped.
- `raw jsonb`: keep the original payload. When a parser bug is found, we can re-normalize without re-fetching.
- `job_matches` keyed by `profile_version`: when your resume changes, old scores are not overwritten; we can re-score and compare.
- `application_events`: an append-only audit trail. You can always answer "who moved this to approved, and when?" (you, an agent, or the system).
- The partial index `WHERE status = 'queued'` keeps the claim query fast even after thousands of finished tasks.

### 11.2 Application state machine

[![States of an application](../../docs/diagrams/nana-application-states.png)](../../docs/diagrams/nana-application-states.svg)

<details>
<summary>Mermaid code: States of an application</summary>

```mermaid
stateDiagram-v2
    [*] --> pending_review
    pending_review --> approved: you approve
    pending_review --> rejected: you reject
    approved --> rejected: you change your mind
    rejected --> approved: you change your mind
    approved --> tailoring
    tailoring --> resume_review
    resume_review --> tailoring: you request changes
    resume_review --> ready_to_apply: you approve resume
    ready_to_apply --> filling
    filling --> needs_input: unknown question
    needs_input --> filling: you answer
    filling --> ready_to_submit: form complete
    filling --> manual_required: unsupported form or captcha
    ready_to_submit --> submitted: you click Submit
    manual_required --> submitted: you apply yourself
    submitted --> interviewing
    submitted --> closed
    interviewing --> closed
    rejected --> [*]
    closed --> [*]
```

</details>

Only the Node API performs transitions, and it rejects illegal ones (e.g. `pending_review` to `submitted`). Every transition writes an `application_events` row. Phase 1 uses only `pending_review`, `approved`, `rejected`. **As built:** you can switch between `approved` and `rejected` until tailoring starts, to undo a mis-click. The table lives in `apps/api/src/jobs/state-machine.ts`, and a test checks it against the database `CHECK` list.

---

## 12. Cross-cutting concerns

| Concern | Design |
|---|---|
| **Laptop sleep** | Scouts only run while the machine is awake. On wake, the scheduler runs missed jobs once (not N times). If 24/7 discovery matters, discovery can move to a small always-on box later while LLM scoring stays local. |
| **LLM failures** | Gateway has timeout, retry with back-off, JSON-schema validation; invalid output is retried once, then the task fails visibly. Never silently store a bad score. |
| **Long JDs** | Strip boilerplate (benefits, EEO text), truncate to a token budget, log when truncation happened. |
| **Rate limits / politeness** | Per-host rate limit (e.g. 1 req/2s), `User-Agent` naming the tool, respect `robots.txt` for generic pages, cache with ETag/Last-Modified. |
| **Secrets** | `.env` (never committed), `.env.example` documented. Gmail OAuth tokens stored encrypted at rest. DB bound to localhost only. |
| **PII** | Your resume, phone and answers stay local. If any agent is pointed at a cloud LLM, that is an explicit per-agent config, logged. |
| **Observability** | `llm_calls` table (agent, model, prompt hash, latency, tokens, ok), `tasks.last_error`, screenshots for every form-fill attempt. A simple "System" page in the UI shows queue depth, failures and LLM latency. |
| **Testing** | Source adapters tested against saved fixture payloads (no network in tests). Scorer and tailor have small golden datasets. Tailor validator has unit tests for every "not allowed" rule. State machine has a transition-table test. |

---

## 13. Repository layout (proposed)

```
Nana/
├── README.md
├── docs/
│   ├── SYSTEM_DESIGN.md        ← this file
│   └── adr/                    ← one short file per major decision
├── contracts/                  ← JSON Schemas for task payloads (shared Node + Python)
├── db/
│   └── migrations/             ← SQL migrations (single owner: Node)
├── apps/
│   ├── api/                    ← Node.js (NestJS), TypeScript
│   └── web/                    ← Angular
├── agents/                     ← Python (uv), package nana_agents
│   └── nana_agents/
│       ├── harness/            ← task loop, retries, tracing, tool registry
│       ├── llm/                ← OpenAI-compatible gateway
│       ├── scouts/             ← greenhouse.py, lever.py, ashby.py, alerts_gmail.py, remote_*.py
│       ├── matching/
│       ├── tailoring/          ← Phase 2
│       ├── applying/           ← Phase 3
│       ├── outreach/           ← Phase 4
│       └── interview/          ← Phase 5
├── infra/
│   └── docker-compose.yml      ← PostgreSQL 16 + pgvector
└── .env.example
```

**Why one owner for migrations (Node):** if both Node and Python could change the schema, you'd get two migration histories fighting over one database. Python reads and writes data but never changes the schema.

### 13.1 The LLM client (the one piece of Python worth showing now)

```python
from openai import OpenAI
from pydantic import BaseModel

from nana_agents.config import settings


class FitScore(BaseModel):
    score: int
    matched_skills: list[str]
    missing_must_haves: list[str]
    reasons: list[str]


client = OpenAI(
    base_url=settings.llm_base_url,   # "http://127.0.0.1:8080/v1"
    api_key=settings.llm_api_key or "local",
    timeout=settings.llm_timeout_s,
)


def score_job(profile_text: str, jd_text: str) -> FitScore:
    response = client.chat.completions.create(
        model=settings.llm_model,
        temperature=0,
        messages=[
            {"role": "system", "content": "You score job fit. Reply only with JSON."},
            {"role": "user", "content": f"PROFILE:\n{profile_text}\n\nJOB:\n{jd_text}"},
        ],
        response_format={
            "type": "json_schema",
            "json_schema": {"name": "FitScore", "schema": FitScore.model_json_schema()},
        },
    )
    return FitScore.model_validate_json(response.choices[0].message.content)
```

**Level 1, line by line:**
- `from openai import OpenAI`: the official OpenAI Python SDK. We use it only as an HTTP client for the **OpenAI-compatible protocol**, which llama.cpp, Ollama, vLLM and most cloud providers speak. Nothing goes to OpenAI.
- `from pydantic import BaseModel`: Pydantic defines a data shape as a Python class and validates data against it.
- `class FitScore(BaseModel)`: the exact shape we expect back. `score: int` means "must be an integer"; `list[str]` means "a list of strings".
- `base_url=settings.llm_base_url`: **this line is what makes it swappable.** Point it at `127.0.0.1:8080/v1` today, a cloud endpoint tomorrow, by changing `.env` only.
- `api_key=settings.llm_api_key or "local"`: llama.cpp ignores the key, but the SDK requires one. `or` returns the right side when the left is empty, so we pass a placeholder.
- `timeout=...`: a local model can hang; without a timeout the worker would wait forever and the task would never be retried.
- `temperature=0`: makes output as repeatable as possible. Scoring should not change on every run.
- `response_format={"type": "json_schema", ...}`: asks the server to **constrain generation** to our schema. `FitScore.model_json_schema()` turns the Pydantic class into a JSON Schema automatically, so the class is the single definition. **[Assumption: your llama.cpp build supports `json_schema` in `response_format`; Phase 0 verifies this. Fallback: llama.cpp's grammar option, or validate-and-retry.]**
- `FitScore.model_validate_json(...)`: parses the reply **and** checks every field. If the model returns `"score": "high"`, this raises an error instead of letting bad data into the database.

**Level 2, why:** this is the "trust but verify" boundary around the LLM. Everything the model returns is treated like untrusted user input: constrained at generation, validated on arrival. The rest of the system only ever sees a typed `FitScore`.

---

## 14. Phased delivery

Each phase ends with something you can actually use, and is verified before the next begins.

| Phase | Delivers | You can... | Rough size |
|---|---|---|---|
| **0. Foundations** | Repo skeleton, docker Postgres, migrations, Node API health check, Python harness that claims a dummy task, LLM smoke test against port 8080 (incl. JSON-schema support check) | See the pipe works end to end | 2–3 days |
| **1. MVP: Discover, store, notify, review** | Scouts (Greenhouse, Lever, Ashby, JSON-LD fallback, 3–4 remote feeds, Gmail alert ingestion, optional Nana Clipper extension for LinkedIn; 1b: logged-out Playwright scouts for YC, Cutshort, Wellfound, LinkedIn guest search, career pages. Naukri via alert emails only), dedupe, hard filters, LLM scoring, Telegram digest, Angular review queue (approve/reject, filters, sort by score), Excel export | **Use Nana daily for discovery** | 2–3 weeks |
| **2. Truthful tailoring** | Fact store from resume, tailor + validator, diff review, PDF render | Get a tailored, verified resume per approved job | 1–2 weeks |
| **3. Assisted apply + answer memory** | Playwright form filler for Greenhouse/Lever/Ashby with autonomy gates (§2.6), answer memory, ask-me flow, copy-ready answers in Nana's UI for LinkedIn/Naukri jobs you apply to yourself | Apply in minutes instead of half an hour | 2–3 weeks |
| **4. Outreach** | Posting-only email finder (§9.3), sentence and domain checks, drafts, one-tap daily batch, daily cap | Send targeted HR emails safely | 1 week |
| **5. Interview prep + mock interviews** | Prep packs with sources, persona interviewer, scorecards | Practice per application | 2 weeks |
| **6. Hardening** | Scorer evals from your approve/reject history, metrics page, backups | Trust the numbers | ongoing |

**Why this order:** discovery and review is where most of your time goes today, and it's the lowest-risk part (read-only). Applying and emailing act in the world under your name, so they come after the data model and the approval flow have proven themselves.

---

## 15. Decisions log

| # | Decision | Alternatives considered | Why |
|---|---|---|---|
| D1 | Naukri: alert emails only, never browsed. LinkedIn: alert emails + logged-out Playwright public search (+ optional extension). Never automate applying on either. | Logged-in bots; logged-in scheduled search (v0.2) | Account bans, ToS, fragility. Updated v0.5 after your review. |
| D2 | Discovery as deterministic adapters, LLM only for judgment | LLM "browsing agents" per source | Speed, determinism, testability, local LLM capacity. |
| D3 | PostgreSQL as queue (`SKIP LOCKED`) | Redis/BullMQ, RabbitMQ, Celery | One user, low volume; one less service. Revisit at much larger scale. |
| D4 | Node owns state + schema, Python owns work | Python does everything / Node does everything | Respects your chosen stack and keeps rules in one place. |
| D5 | Postgres is truth, Excel is export | Excel as primary store | Avoids two sources of truth. |
| D6 | Autonomy level per gate with earned autonomy (§2.6): auto shortlist with undo window, auto resume when validated, auto submit after 10 clean supervised runs per ATS, batched email | Manual approval everywhere (v0.1) / fully automatic everything | You asked for less approval; irreversible steps keep a cheap check. Updated v0.3. |
| D7 | OpenAI-compatible, configurable LLM client | Hard-wired llama.cpp calls | Swap models/providers per agent via config. |
| D9 | HR email only from the posting itself (JD text or its JSON-LD), found by regex and never by the LLM | Email finders, scraping company sites, guessing address patterns | Your decision; also avoids spam, wrong recipients and invented addresses. Added v0.5. |
| D8 | Own small harness first, frameworks later | LangGraph / CrewAI from day 1 | You want to learn agents from scratch; a framework hides the loop you're trying to understand. LangGraph remains an option for Phase 3 if the form agent gets complex. |

---

## 16. Open questions for you

1. **Local model:** which model, size and context length runs on 8080, and is it llama.cpp, Ollama, LM Studio or something else? (Changes concurrency, prompt size, and whether embeddings are available.)
2. **Search filters:** target locations (Kolkata, Bengaluru, remote India, remote global?), experience band (I assume 1–3 years), and minimum salary if any.
3. **Notification channel:** Telegram (my recommendation), email, or both?
4. ~~LinkedIn/Naukri approach~~ Answered 2026-11-06: Naukri alert emails only; LinkedIn alerts + logged-out Playwright (§6.2).
5. **Seed companies:** any specific companies you want on day one? Otherwise I'll draft a starter list (Salesforce partners/ISVs and TS product companies) for you to prune.

---

## 17. What I have not verified

- Public ATS endpoint shapes and remote job APIs (network to them is blocked from my environment).
- Your local LLM's API surface, JSON-schema support, embeddings support and speed.
- Current LinkedIn/Naukri alert email formats (needed for the parsers; we'll use real emails from your inbox as fixtures).

All three are checked in Phase 0 before any feature work.
