# Review: KartikeyaMohan/job_search_agent vs the Nana design

| | |
|---|---|
| Repo | https://github.com/KartikeyaMohan/job_search_agent |
| Commit reviewed | `033f0f8` (single commit, 2026-09-19) |
| Size | About 3,400 lines of Python, plus data files |
| Method | I read every source file. I did **not** run it: it needs an Anthropic API key and network access to the job sites, and my environment blocks those sites. Everything below comes from reading the code, unless a row says otherwise. |

## 1. What it is

A terminal app (Typer + Rich) with four CrewAI agents: research, matching, resume, outreach. It uses the Claude API, SQLite through SQLAlchemy, a ChromaDB vector store with local sentence-transformer embeddings, Playwright and BeautifulSoup scrapers (LinkedIn guest search, Wellfound, any careers page), the JSearch API on RapidAPI, and a small keyword/TF-IDF "ATS" scorer.

It's a good learning project, and close to what you described. It isn't something to build Nana on top of, for three reasons:

1. **Different stack.** It's Python-only, uses SQLite, and is hard-wired to Claude. Nana is Node + Angular + PostgreSQL + Python with your local LLM.
2. **The agents are in the wrong places.** That's the exact problem discussed in design §2.2.
3. **It has several data-integrity bugs** (§3 below) that would quietly hurt your results.

## 2. Verdict per part

| Part | Verdict | Why |
|---|---|---|
| LinkedIn guest search (Playwright, logged out) | **Reuse the idea, rewrite it** | This is design §6.2.2 (B4). Its URL uses LinkedIn's `f_TPR` "time posted" filter, so `f_TPR=r3600` should mean "posted in the last hour", which is exactly your fresh-jobs requirement **[Unverified: needs one live run]**. Its problems: it runs headless with a fake Chrome 120 user-agent string, it has no captcha or sign-in-wall stop, and it catches every error and returns an empty list, so a blocked run looks the same as "no jobs today". |
| Keyword / TF-IDF "ATS" scorer | **Reuse the idea, rewrite it with your vocabulary** | A cheap, instant pre-score is a great fit for a slow local LLM: score everything with keywords, and send only the top ones to the LLM. But its tech word list has no Salesforce terms. Because it drops words of 3 letters or fewer unless they're in that list, **LWC and CPQ are never counted at all**, and Apex and SOQL only count when they appear twice in the JD. For a Salesforce Developer profile that makes the score close to random. |
| Retry with exponential back-off | **Reuse the pattern** | Sound, but tied to the Anthropic SDK. Nana's version wraps the OpenAI-compatible client. |
| JSearch (RapidAPI) adapter | **Optional later** | A legal way to get aggregated listings (the adapter says Indeed, Glassdoor, LinkedIn, ZipRecruiter) **[Unverified coverage; the free tier is about 200 requests a month per the repo]**. It could become a Nana source adapter if alerts plus the free feeds aren't enough. |
| Outreach drafts | **Reuse prompt ideas only** | Drafts only, never sends. The tone and length guidance is decent. Nana's §9 rule still applies: only an address the posting itself lists. |
| Wellfound scraper | **Replace** | **It invents data.** A card with no title becomes "Software Engineer", and a card with no location becomes "Remote". A fake "Remote" passes a remote filter silently. |
| Generic careers-page scraper | **Replace** with ATS APIs + JSON-LD (design §6.1) | It takes the company name from the first part of the domain, so every job on `boards.greenhouse.io` belongs to a company called "Boards", and every job on `jobs.lever.co` to "Jobs". Unknown locations also default to "Remote". It ignores `schema.org/JobPosting` JSON-LD, the most reliable data on most career pages. Minor: its `search()` doesn't accept `max_days`, unlike the base class, so it would crash if wired into the research agent. |
| CrewAI research and matching agents | **Replace** with plain code | The LLM's only job there is to decide to call one function with arguments we already know. That's an LLM call (cost and latency) for a deterministic step. |
| Matching | **Replace** | Every run re-scores the top 50 jobs. Because the list is sorted by score with unscored jobs last, **once 50 jobs have scores, new jobs are never scored**. The "semantic" score only reads the first 500 characters of the JD, which is usually the "About us" paragraph. |
| Resume tailoring | **Replace** with the fact store + validator (design §7) | Truthfulness rests on one prompt line ("Do NOT fabricate"). The same prompt pushes "Missing keywords to incorporate" and "Target: >85%", which pulls the model toward adding skills. It also cuts the resume to 3,000 characters. **Your resume is 7,920 characters of text** (I measured it), so more than half of it, including page 2, never reaches the model. |
| SQLite + SQLAlchemy | **Replace** with PostgreSQL | Your stack choice. Nana also uses Postgres as the task queue and state machine store. |
| Claude-only LLM | **Replace** | Nana uses an OpenAI-compatible client pointed at your local LLM. |
| `data/` folder | **Don't copy** | It contains the author's own resumes, profile and job database. |

## 3. License: reuse ideas, not code

**Fact:** the repo has no LICENSE file and the README states no license. **Inference (not legal advice):** with no license, the author keeps all rights by default, so we have no permission to copy the code into Nana. Nana reimplements the good ideas (guest-search URL, the `f_TPR` filter, keyword pre-scoring, back-off) in its own code. If you want to copy any file directly, ask the author to add a license such as MIT.

## 4. What this changes in the Nana plan

- **Added:** a keyword pre-score with a Salesforce + TypeScript vocabulary, run before any LLM call (cheap, explainable, works with no LLM at all).
- **Added:** LinkedIn guest search uses the `f_TPR` time filter for "posted in the last hour", in Phase 1b, on your laptop.
- **Kept as rules:** adapters never invent a value. A missing location is stored as unknown, never "Remote", and items missing a title or link are skipped and counted.
- **Kept as rules:** scrapers report "blocked" separately from "no results".
- **Unchanged:** stack, phases, autonomy levels, the email rule, and Naukri as alert emails only.
