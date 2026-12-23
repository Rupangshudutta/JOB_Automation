# Graph Report - JOB_Automation  (2026-11-09)

## Corpus Check
- 88 files · ~54,633 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 13 file(s) not represented in the graph (top: (none) 5, .css 2, .bat 2)

## Summary
- 880 nodes · 1951 edges · 52 communities (41 shown, 11 thin omitted)
- Extraction: 91% EXTRACTED · 9% INFERRED · 0% AMBIGUOUS · INFERRED: 167 edges (avg confidence: 0.91)
- Token cost: 0 input · 0 output

## Community Hubs (Navigation)
- test_store.py
- facts.py
- test_llm_client.py
- test_queue.py
- KeywordScorer
- test_filters_and_scoring.py
- web
- LLMOutputError
- facts.py
- web/package.json
- tailor.py
- store.py
- profile.py
- api/package.json
- StubLLM
- jobs.controller.ts
- app.module.ts
- test_scouts.py
- cli.py
- task-contract.ts
- render.py
- DiscoveryService
- postgres
- Phase 0 walkthrough: how Nana finds a job, line by line
- Phase 0 walkthrough: how Nana finds a job, line by line
- compilerOptions
- app/app.ts
- cmd_resume_import
- api.integration.test.ts
- jobs.service.ts
- check_contract
- Nana: Job Search Automation System Design
- text.py
- discovery.controller.ts
- prepare
- client.py
- JsonLLM
- 6. Discovery (the scouts), MVP
- worker.py
- Nana/README.md
- 2. The hard truths first (where I disagree with parts of the requirement)
- Review: KartikeyaMohan/job_search_agent vs the Nana design
- 9. Outreach email (Phase 4)
- 7. Resume tailoring that stays truthful (Phase 2)
- 8. Form-filling agent and answer memory (Phase 3)
- filters.py
- profile_summary.md
- nana-agents

## God Nodes (most connected - your core abstractions)
1. `PoliteClient` - 38 edges
2. `KeywordScorer` - 27 edges
3. `SearchProfile` - 24 edges
4. `LLMClient` - 23 edges
5. `ScoutResult` - 23 edges
6. `store_postings()` - 22 edges
7. `TaskContext` - 21 edges
8. `run_scout()` - 21 edges
9. `JobPosting` - 21 edges
10. `Nana: Job Search Automation System Design` - 19 edges

## Surprising Connections (you probably didn't know these)
- `13.1 The LLM client (the one piece of Python worth showing now)` --references--> `FitScore`  [INFERRED]
  Nana/docs/SYSTEM_DESIGN.md → Nana/agents/nana_agents/llm/fit.py
- `Location eligibility` --references--> `_word_pattern()`  [INFERRED]
  Nana/docs/PHASE0_WALKTHROUGH.md → Nana/agents/nana_agents/pipeline/filters.py
- `3.2 At-least-once delivery and retries` --references--> `PermanentError`  [INFERRED]
  Nana/docs/PHASE0_WALKTHROUGH.md → Nana/agents/nana_agents/errors.py
- `6. Hard filters: the cheap checks before scoring` --references--> `prepare()`  [INFERRED]
  Nana/docs/PHASE0_WALKTHROUGH.md → Nana/agents/nana_agents/pipeline/store.py
- `8. Storing jobs: dedupe, one transaction per posting` --references--> `_insert_job()`  [INFERRED]
  Nana/docs/PHASE0_WALKTHROUGH.md → Nana/agents/nana_agents/pipeline/store.py

## Import Cycles
- None detected.

## Communities (52 total, 11 thin omitted)

### Community 0 - "test_store.py"
Cohesion: 0.06
Nodes (58): _scout_result(), PermanentError, SourceBlocked, SourceError, SourceGone, handle_ats(), handle_himalayas(), handle_himalayas_search() (+50 more)

### Community 1 - "facts.py"
Cohesion: 0.20
Nodes (11): _assign_ids(), Bullet, Contact, Education, Entry, Group, parse_contact(), _phones() (+3 more)

### Community 2 - "test_llm_client.py"
Cohesion: 0.18
Nodes (13): handle_score_llm(), LLMClient, score_job(), make_settings(), Answer, _settings(), test_bad_reply_gets_one_repair_attempt_that_names_the_error(), test_check_falls_back_when_the_server_rejects_json_schema() (+5 more)

### Community 3 - "test_queue.py"
Cohesion: 0.10
Nodes (22): claim(), complete(), enqueue(), fail(), reap_stuck(), retry_delay_s(), Task, _row() (+14 more)

### Community 4 - "KeywordScorer"
Cohesion: 0.17
Nodes (6): cmd_scout(), KeywordScore, KeywordScorer, test_keyword_score_counts_lwc_and_cpq(), test_keyword_score_needs_whole_words(), test_keyword_score_ranks_unrelated_jobs_low()

### Community 5 - "test_filters_and_scoring.py"
Cohesion: 0.18
Nodes (10): parse_experience(), dedupe_key(), html_to_markdown(), test_canonical_url_drops_tracking_and_normalizes_host(), test_dedupe_key_ignores_case_and_punctuation(), test_html_to_markdown_keeps_mailto_links_and_drops_scripts(), test_location_eligibility(), test_parse_experience() (+2 more)

### Community 6 - "web"
Cohesion: 0.05
Nodes (41): build, serve, test, builder, configurations, defaultConfiguration, options, cli (+33 more)

### Community 7 - "LLMOutputError"
Cohesion: 0.18
Nodes (4): LLMOutputError, CheckStep, FitScore, 9. The LLM client: treat model output as untrusted input

### Community 8 - "facts.py"
Cohesion: 0.18
Nodes (15): check_against_pdf(), must_exist(), import_resume(), normalize(), _RawBulletGroup, _RawEntry, _RawResume, _raw() (+7 more)

### Community 9 - "web/package.json"
Cohesion: 0.06
Nodes (42): dependencies, @angular/compiler@^22.2.0, @angular/forms@^22.2.0, @angular/platform-browser@^22.2.0, @angular/router@^22.2.0, rxjs@~7.8.0, tslib@^2.3.0, devDependencies (+34 more)

### Community 10 - "tailor.py"
Cohesion: 0.13
Nodes (11): FactStore, build_content(), _experience_years(), _job_prompt(), _numbers(), tailor(), TailorDraft, _TailoredBullet (+3 more)

### Community 11 - "store.py"
Cohesion: 0.20
Nodes (9): _enqueue_llm(), filter_reason(), _insert_job(), relevance_reason(), rescore_jobs(), RescoreStats, save_match(), store_postings() (+1 more)

### Community 13 - "api/package.json"
Cohesion: 0.07
Nodes (32): dependencies, @nestjs/common@12.3.2, @nestjs/core@12.3.2, @nestjs/platform-express@12.3.2, pg@8.23.1, reflect-metadata@0.2.2, rxjs@7.8.2, zod@4.6.7 (+24 more)

### Community 14 - "StubLLM"
Cohesion: 0.24
Nodes (5): stub(), StubLLM, do_GET(), do_POST(), _send()

### Community 15 - "jobs.controller.ts"
Cohesion: 0.10
Nodes (12): JobsController, DecisionBody, decisionBodySchema, JOB_VIEWS, jobIdSchema, JobView, ListJobsQuery, listJobsQuerySchema (+4 more)

### Community 16 - "app.module.ts"
Cohesion: 0.17
Nodes (10): createApp(), AppModule, APP_CONFIG, AppConfig, envSchema, loadConfig(), DbService, HealthController (+2 more)

### Community 17 - "test_scouts.py"
Cohesion: 0.10
Nodes (23): database_url(), db(), fixture_json(), fixture_text(), profile(), _client(), test_ashby_joins_secondary_locations(), test_client_reports_403_as_blocked_not_as_empty() (+15 more)

### Community 18 - "cli.py"
Cohesion: 0.17
Nodes (11): build_parser(), cmd_company_add(), cmd_jobs(), cmd_llm_check(), cmd_rescore(), cmd_worker(), _http(), main() (+3 more)

### Community 19 - "task-contract.ts"
Cohesion: 0.20
Nodes (5): client, MIGRATIONS_DIR, contractSchema, ScheduledType, pg

### Community 20 - "render.py"
Cohesion: 0.29
Nodes (4): _e(), pdf_filename(), render_pdf(), resume_html()

### Community 21 - "DiscoveryService"
Cohesion: 0.12
Nodes (3): DiscoveryController, DiscoveryService, TaskContract

### Community 22 - "postgres"
Cohesion: 0.11
Nodes (18): POSTGRES_DB, POSTGRES_PASSWORD, POSTGRES_USER, interval, retries, test, timeout, container_name (+10 more)

### Community 23 - "Phase 0 walkthrough: how Nana finds a job, line by line"
Cohesion: 0.25
Nodes (8): 12. How the tests prove all this, 14. Known limits and what comes next, 1. Run it yourself, 4. The scheduler: windows and idempotency keys, 6. Hard filters: the cheap checks before scoring, 7. The keyword score, Location eligibility, Phase 0 walkthrough: how Nana finds a job, line by line

### Community 24 - "Phase 0 walkthrough: how Nana finds a job, line by line"
Cohesion: 0.27
Nodes (4): SchedulerService, 10. The Node API in Angular terms, The guard against pile-ups, ZodPipe: validation at the boundary

### Community 25 - "compilerOptions"
Cohesion: 0.12
Nodes (16): compilerOptions, emitDecoratorMetadata, esModuleInterop, experimentalDecorators, forceConsistentCasingInFileNames, module, moduleResolution, noImplicitOverride (+8 more)

### Community 26 - "app/app.ts"
Cohesion: 0.07
Nodes (24): @angular/common@^22.2.0, @angular/core@^22.2.0, App, appConfig, describeError(), POSTED_OPTIONS, Tab, TABS (+16 more)

### Community 27 - "cmd_resume_import"
Cohesion: 0.40
Nodes (4): cmd_resume_import(), load_facts(), pdf_text(), save_facts()

### Community 28 - "api.integration.test.ts"
Cohesion: 0.18
Nodes (7): Board, ManualRunResult, manualKey(), scheduleKey(), windowStart(), Json, MIGRATE_SCRIPT

### Community 29 - "jobs.service.ts"
Cohesion: 0.23
Nodes (11): NANA_ROOT, DecisionResult, JobPage, JobSummary, VIEW_CONDITIONS, APPLICATION_STATUSES, ApplicationStatus, canTransition() (+3 more)

### Community 31 - "Nana: Job Search Automation System Design"
Cohesion: 0.13
Nodes (15): 0. How to read this document, 10. Interview prep and mock interviewer (Phase 5), 12. Cross-cutting concerns, 13.1 The LLM client (the one piece of Python worth showing now), 13. Repository layout (proposed), 14. Phased delivery, 15. Decisions log, 16. Open questions for you (+7 more)

### Community 32 - "text.py"
Cohesion: 0.18
Nodes (7): _vocabulary(), canonical_url(), _is_tracking(), normalize_words(), url_hash(), 8. Storing jobs: dedupe, one transaction per posting, 6.2 Scout B: LinkedIn and Naukri (v0.5)

### Community 33 - "discovery.controller.ts"
Cohesion: 0.32
Nodes (4): ZodPipe, RunBody, runBodySchema, zod

### Community 37 - "6. Discovery (the scouts), MVP"
Cohesion: 0.22
Nodes (9): 6.1 Scout A: company career pages (top, mid, small companies), 6.2.1 Alert emails (B3), 6.2.2 Logged-out Playwright browsing (v0.4, replaces logged-in B2), 6.3 Scout C: fresh remote openings (posted under about 1 hour), 6.4 Mass-hiring detector, 6.5 Matching and scoring, 6.6 Storage: PostgreSQL vs Excel, 6.7 Notification (+1 more)

### Community 40 - "worker.py"
Cohesion: 0.17
Nodes (3): _describe(), Worker, test_score_task_saves_the_llm_score_next_to_the_keyword_score()

### Community 41 - "Nana/README.md"
Cohesion: 0.33
Nodes (4): Ground rules, Layout, Nana, Quick start

### Community 42 - "2. The hard truths first (where I disagree with parts of the requirement)"
Cohesion: 0.29
Nodes (7): 2.1 Scraping and auto-applying on LinkedIn and Naukri: I don't think we should do it, 2.2 "3 different agents for discovery" are not really agents, 2.3 There is no single "ATS score", 2.4 Mass emailing HR addresses, 2.5 The local LLM is the main capacity limit, 2.6 Less human approval: autonomy levels per gate (v0.3, after your review comment), 2. The hard truths first (where I disagree with parts of the requirement)

### Community 45 - "Review: KartikeyaMohan/job_search_agent vs the Nana design"
Cohesion: 0.33
Nodes (5): 1. What it is, 2. Verdict per part, 3. License: reuse ideas, not code, 4. What this changes in the Nana plan, Review: KartikeyaMohan/job_search_agent vs the Nana design

### Community 48 - "9. Outreach email (Phase 4)"
Cohesion: 0.40
Nodes (5): 9.1 The rule (your decision, 2026-11-06), 9.2 Checks on each address found, 9.3 How the finder works, 9.4 Sending, 9. Outreach email (Phase 4)

### Community 49 - "7. Resume tailoring that stays truthful (Phase 2)"
Cohesion: 0.50
Nodes (4): 7.1 The fact store, 7.2 What the tailor may and may not do, 7.3 The validator (code, not LLM), 7. Resume tailoring that stays truthful (Phase 2)

### Community 50 - "8. Form-filling agent and answer memory (Phase 3)"
Cohesion: 0.50
Nodes (4): 8.1 Where it runs, and the submit gate, 8.2 The agent loop, 8.3 Answer memory, 8. Form-filling agent and answer memory (Phase 3)

### Community 51 - "filters.py"
Cohesion: 0.20
Nodes (6): location_eligibility(), title_exclusion(), _word_pattern(), 11.1 MVP DDL (Phase 1), 11.2 Application state machine, 11. Data model

## Knowledge Gaps
- **1 isolated node(s):** `nana-agents`
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 326 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **11 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `10. The Node API in Angular terms` connect `Phase 0 walkthrough: how Nana finds a job, line by line` to `discovery.controller.ts`, `jobs.controller.ts`, `app.module.ts`, `test_scouts.py`, `DiscoveryService`, `Phase 0 walkthrough: how Nana finds a job, line by line`?**
  _High betweenness centrality (0.222) - this node is a cross-community bridge._
- **Are the 12 inferred relationships involving `PoliteClient` (e.g. with `_scout_result()` and `TaskContext`) actually correct?**
  _`PoliteClient` has 12 INFERRED edges - model-reasoned connections that need verification._
- **What connects `nana-agents` to the rest of the system?**
  _1 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `test_store.py` be split into smaller, more focused modules?**
  _Cohesion score 0.057509157509157506 - nodes in this community are weakly interconnected._
- **Why does `db()` connect `test_scouts.py` to `Phase 0 walkthrough: how Nana finds a job, line by line`, `cli.py`?**
  _High betweenness centrality (0.154) - this node is a cross-community bridge._
- **Are the 5 inferred relationships involving `KeywordScorer` (e.g. with `TaskContext` and `Worker`) actually correct?**
  _`KeywordScorer` has 5 INFERRED edges - model-reasoned connections that need verification._
- **Should `test_queue.py` be split into smaller, more focused modules?**
  _Cohesion score 0.10476190476190476 - nodes in this community are weakly interconnected._