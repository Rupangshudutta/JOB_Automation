# Phase 0 walkthrough: how Nana finds a job, line by line

This is a guided tour of the code that exists today. Read it next to the files it names.
Each section has two levels:

- **Line by line**: what each keyword, operator and call does.
- **Why it is built this way**: the engineering reason, the alternative we did not pick, and what could still go wrong.

The goal is that you can read similar code on your own and change Nana yourself.

Contents:

1. Run it yourself
2. The whole trip of one job
3. The task queue: one table, one lock rule
4. The scheduler: windows and idempotency keys
5. A scout: parse and fetch, and the polite HTTP client
6. Hard filters: the cheap checks before scoring
7. The keyword score
8. Storing jobs: dedupe, one transaction per posting
9. The LLM client: treat model output as untrusted input
10. The Node API in Angular terms
11. Approving a job: the decision transaction
12. How the tests prove all this
13. Try it yourself
14. Known limits and what comes next

---

## 1. Run it yourself

You need PostgreSQL 16 (Docker), Node 22.9 or newer, and [uv](https://docs.astral.sh/uv/) for Python.

```bash
# 1. Database (from the Nana folder)
docker compose -f infra/docker-compose.yml up -d

# 2. Config: copy the example and adjust if needed (on Windows: copy .env.example .env)
cp .env.example .env

# 3. Schema
cd apps/api
npm ci
npm run migrate          # prints "applied 0001_init.sql"; run it again and it says "database is up to date"

# 4. Terminal 1: the API and its scheduler
npm run dev              # builds, then serves http://127.0.0.1:3000/api

# 5. Terminal 2: the Python worker
cd agents
uv sync
uv run nana worker       # waits for tasks; Ctrl+C to stop

# 6. See what it found
curl "http://127.0.0.1:3000/api/jobs?limit=20"
uv run nana jobs --limit 20          # same list, printed by the Python CLI

# 7. Check your local model (with your LLM server running on port 8080)
uv run nana llm-check
```

What happened on the first real run (2026-11-06, in the build container):

| Source | Received | New | Filtered out |
|---|---|---|---|
| Himalayas feed (5 pages) | 100 | 100 | 97 |
| Himalayas search (4 queries, 2 pages each) | 160 | 131 | 115 |
| Remote OK | 99 | 99 | 78 |
| We Work Remotely | 25 | 25 | 17 |
| Remotive | 12 | 12 | 5 |

367 jobs were stored in about 30 seconds. 54 were left for review after filters and dedupe, and 12 of them were Salesforce roles open to India with a keyword score from 46 to 83. Filtered jobs are not deleted: `GET /api/jobs?view=filtered` shows them with the reason.

---

## 2. The whole trip of one job

[![How a job reaches the review list](../../docs/diagrams/nana-phase0-flow.png)](../../docs/diagrams/nana-phase0-flow.svg)

<details>
<summary>Mermaid code: How a job reaches the review list</summary>

```mermaid
flowchart TB
    S["Node scheduler<br/>every minute"] -->|"INSERT task<br/>key = source + window"| T[("tasks table")]
    U["You: POST /api/discovery/run"] --> T
    T -->|"claim with<br/>FOR UPDATE SKIP LOCKED"| W["Python worker"]
    W -->|"fetch_* via PoliteClient"| F["Job site API or RSS feed"]
    F -->|"JSON or RSS"| P["parse_* makes JobPosting"]
    P --> R["prepare: filters,<br/>dedupe key, years"]
    R --> J[("jobs + job_matches")]
    J -->|"keyword score 40+<br/>and LLM switched on"| T2["score.llm task"]
    T2 --> L["Your local LLM :8080"]
    L --> J
    J --> A["GET /api/jobs<br/>review list"]
    A --> D["POST /api/jobs/:id/decision"]
    D --> AP[("applications +<br/>application_events")]
```

</details>

Who owns what:

| Part | Owner | Why |
|---|---|---|
| Schema (migrations) | Node, `apps/api/scripts/migrate.mjs` | One migration history. Two owners would fight over one database. |
| When to look for jobs | Node, `SchedulerService` | The API is always running; it is the natural clock. |
| Doing the work (HTTP, parsing, LLM) | Python worker | Python has the better libraries for scraping, text and LLMs. |
| Application state (approve, reject, ...) | Node, `JobsService` + `state-machine.ts` | Every state change goes through one place that checks the rules. |
| The list of task types | `contracts/task-types.json` | Both sides read it. The worker refuses to start if they disagree. |

The two languages never call each other. They meet only in PostgreSQL: Node writes a row into `tasks`, Python picks it up. That is the whole integration. If the worker is off, tasks simply wait.

One deviation from the design doc: the Python pipeline enqueues `score.llm` tasks itself, right after it stores a promising job. Sending that through Node would add a round trip and gain nothing.

---

## 3. The task queue: one table, one lock rule

File: `agents/nana_agents/harness/queue.py`

**Mental model:** a queue is just a table with a `status` column, plus a rule for how two workers avoid taking the same row. Redis or RabbitMQ would add a second system to run and back up. For one user and a few hundred tasks a day, PostgreSQL is enough (design decision D3).

### 3.1 Claiming a task

```sql
UPDATE tasks
SET    status = 'running',
       locked_by = %(worker)s,
       locked_at = now(),
       attempts = attempts + 1
WHERE  id = (
    SELECT id
    FROM   tasks
    WHERE  status = 'queued'
      AND  run_after <= now()
      AND  type = ANY(%(types)s)
    ORDER  BY priority DESC, run_after
    LIMIT  1
    FOR UPDATE SKIP LOCKED
)
RETURNING id, type, payload, attempts, max_attempts
```

**Line by line**

- `UPDATE tasks SET status = 'running' ...` marks the task as taken. The same statement that picks the row also changes it, so there is no gap between choosing a task and taking it.
- `%(worker)s` is a psycopg placeholder. The value travels separately from the SQL text, so a strange worker name can never change the query (no SQL injection).
- `locked_at = now()` records when the worker took the task. The reaper uses it to spot workers that died (section 3.3).
- `attempts = attempts + 1` counts the attempt when the task is claimed, not when it finishes. If a task crashes the worker every time, the count still rises, and after `max_attempts` the task stops being retried.
- The inner `SELECT` finds the best candidate:
  - `status = 'queued' AND run_after <= now()`: only tasks that are due. A failed task waits because its `run_after` was pushed into the future (section 3.2).
  - `type = ANY(%(types)s)`: psycopg turns the Python list into a PostgreSQL array, so a worker only takes task types it has a handler for.
  - `ORDER BY priority DESC, run_after`: most important first, then the one that has waited longest.
  - `LIMIT 1`: one task per claim.
  - `FOR UPDATE`: lock the chosen row until this statement's transaction ends.
  - `SKIP LOCKED`: if another worker already holds the lock on a row, skip that row instead of waiting for it.
- `RETURNING ...` hands back the updated row, so no second query is needed.

**Why it is built this way**

The worker's connection is in autocommit mode (`nana_agents/db.py`), so the `UPDATE` commits at once and every other worker sees `status = 'running'`. `SKIP LOCKED` covers the moment when two workers run this statement at the same instant: the second one quietly takes the next task instead of blocking.

The test `test_two_workers_never_claim_the_same_task` proves it. With `SKIP LOCKED` deleted, the second worker waits for the first worker's lock and fails with `LockNotAvailable`. We ran that experiment once to make sure the test can actually catch the mistake.

### 3.2 At-least-once delivery and retries

A worker can crash after doing the work but before it marks the task done. The task then runs again later. This is called **at-least-once delivery**, and it means every handler must be safe to repeat (**idempotent**). For discovery that is easy: storing jobs uses `ON CONFLICT (url_hash) DO NOTHING` (section 8), so running the same scout twice stores nothing twice.

When a handler raises, `fail()` puts the task back with a growing pause:

```python
def retry_delay_s(attempts: int) -> int:
    """30 s, 60 s, 120 s, ... capped at one hour."""
    return min(30 * 2 ** max(attempts - 1, 0), 3600)
```

- `2 ** n` is "2 to the power n" in Python, so the delay doubles with each attempt: 30, 60, 120, 240 seconds and so on.
- `max(attempts - 1, 0)` guards against `attempts = 0`, which would give `2 ** -1 = 0.5`.
- `min(..., 3600)` caps the pause at one hour.

**Why exponential back-off:** if a site is down, retrying every second hammers it and fills your logs. Doubling the pause gives it room to recover, and the cap means a long outage still gets retried every hour.

Inside `fail()`, the SQL decides between retrying and giving up:

```sql
status = CASE WHEN %(permanent)s OR attempts >= max_attempts THEN 'dead' ELSE 'queued' END
```

`CASE WHEN ... THEN ... ELSE ... END` is SQL's if/else. A task becomes `dead` when the error is permanent (a 404 means the job board is gone, so retrying cannot help) or when it has used all its attempts. Dead tasks keep `last_error`, and `GET /api/health` lists the latest five, so failures are visible instead of silent.

The worker (`harness/worker.py`) maps exceptions to outcomes:

```python
try:
    self._handlers[task.type](ctx)
except PermanentError as exc:
    queue.fail(self._conn, task, _describe(exc), permanent=True)
except Exception as exc:  # noqa: BLE001  every failure is recorded on the task, never swallowed
    status = queue.fail(self._conn, task, _describe(exc))
    log.exception(...)
else:
    queue.complete(self._conn, task.id)
```

- `self._handlers[task.type]` looks up the handler function by task type, and `(ctx)` calls it.
- `except PermanentError` must come before `except Exception`. Python checks the `except` clauses top to bottom, and `PermanentError` is also an `Exception`.
- `else:` runs only when no exception happened. That is the one place a task is marked done.
- Catching every `Exception` is normally a smell. Here it is deliberate: the worker must survive one bad task and record why it failed. The comment tells the linter and the next reader that this is on purpose.

### 3.3 The reaper

If a worker is killed (laptop lid closed, Ctrl+C at the wrong moment), its task stays `running` forever. `reap_stuck()` runs every 60 seconds in `run_forever()` and puts back any `running` task whose `locked_at` is older than `task_lock_timeout_s` (15 minutes by default).

**What could still go wrong:** a task that legitimately runs longer than 15 minutes would be reaped while it is still running, and then run twice. Nothing in Phase 0 comes close: a full Himalayas crawl takes about 10 seconds. A Phase 3 form-filling task might. It will need either a longer timeout or a heartbeat that refreshes `locked_at` while it works.

---

## 4. The scheduler: windows and idempotency keys

Files: `apps/api/src/discovery/schedule.ts`, `discovery.service.ts`, `scheduler.service.ts`

```ts
export function windowStart(everyMinutes: number, now: Date): Date {
  const windowMs = everyMinutes * 60_000;
  return new Date(Math.floor(now.getTime() / windowMs) * windowMs);
}
```

**Line by line**

- `60_000`: the underscore is a digit separator. It means 60000 and only makes the number easier to read.
- `now.getTime()`: milliseconds since 1970-01-01 UTC.
- Dividing by the window length and rounding down with `Math.floor` gives the window number. Multiplying back gives the window's start.
- Example: at 10:47 with a 30-minute window, the start is 10:30. At 10:59 it is still 10:30. At 11:00 a new window starts.

The task's idempotency key names its window, for example `discover.remoteok:2026-11-06T10:00:00.000Z`. The column `tasks.idempotency_key` is `UNIQUE`, so a second insert with the same key does nothing. The scheduler can therefore tick every minute, restart, or run in two processes at once, and each source still gets at most one task per window.

**Why fixed windows instead of "last run + 30 minutes":** the key can be computed from the clock alone, with nothing to read first. Two schedulers computing the same key at the same moment cannot both win, because the database enforces the unique key.

### The guard against pile-ups

```sql
INSERT INTO tasks (type, payload, idempotency_key)
SELECT $1, $2::jsonb, $3
WHERE NOT EXISTS (
  SELECT 1 FROM tasks WHERE type = $1 AND payload = $2::jsonb AND status IN ('queued', 'running')
)
ON CONFLICT (idempotency_key) DO NOTHING
RETURNING id
```

- `INSERT ... SELECT ... WHERE NOT EXISTS (...)` inserts a row only if the condition holds. It is a conditional insert in a single statement.
- `$1`, `$2`, `$3` are node-postgres placeholders. As in Python, the values travel separately from the SQL.
- `$2::jsonb` casts the parameter to JSON, so `payload = $2::jsonb` compares JSON values (`{}` equals `{}`).
- `ON CONFLICT (idempotency_key) DO NOTHING` is the window rule from above.
- `RETURNING id` returns one row if a task was added and none if not. That is how `enqueue()` knows which happened.

**Why the `NOT EXISTS` guard matters:** suppose the worker is off for a day. Without the guard, Himalayas (every 30 minutes) would collect 48 queued copies, and the worker would fetch the same feed 48 times in a row when it starts. With the guard, a new window adds nothing while the previous task is still waiting. The integration test `schedules each source once per window and never piles up copies` checks exactly this.

`SchedulerService` runs `tick()` once at startup and then every minute. So after a restart or laptop sleep, missed windows are caught up once, not N times. `tick()` never throws: a failed tick is logged and the next minute tries again. The `ticking` flag stops a slow tick from overlapping the next one.

---

## 5. A scout: parse and fetch, and the polite HTTP client

Files: `agents/nana_agents/scouts/feeds.py`, `ats.py`, `base.py`

Every source has two functions:

- `parse_*(data) -> ScoutResult`: pure. Data goes in, `JobPosting`s come out, with no network involved. The tests run it against real responses recorded on 2026-11-06 (`agents/tests/fixtures/`).
- `fetch_*(client, ...) -> ScoutResult`: does the HTTP calls, then hands the data to `parse_*`.

**Why split them:** the hard part (mapping a source's odd fields to ours) is tested fast and offline, without hammering the site, and without tests failing just because the network did. The fetch part is thin.

A parser never invents data. From `parse_himalayas`:

```python
url = _clean(item.get("guid")) or _clean(item.get("applicationLink"))
if not (title and company and url):
    result.skipped += 1
    continue
```

- `item.get("guid")` returns `None` instead of raising when the key is missing. `_clean` turns anything that is not a string into `""`.
- `a or b` returns `a` if it is truthy, otherwise `b`. An empty string is falsy, so the application link is the fallback.
- A posting without a title, company or link is counted in `skipped` and left out. Nana never guesses a value. The skip count is saved in `source_state`, so a source that suddenly skips everything is visible.

### PoliteClient (`scouts/base.py`)

| Site answers | Nana does | Why |
|---|---|---|
| 200 | uses the data | |
| 429 or 5xx | waits (honouring `Retry-After`), retries up to 3 times | Temporary trouble on their side. |
| 429 every time | `SourceBlocked` | They are asking us to stop. |
| 403 | `SourceBlocked`, no retry | We are not welcome. We never disguise ourselves to get around it. |
| 404 or 410 | `SourceGone`, task goes dead | The board no longer exists, so retrying cannot help. |
| network error | retries, then `SourceError` | Usually temporary. |

It also waits at least 2 seconds between two requests to the same host, and it sends an honest User-Agent, `Nana/0.1 (personal job search assistant)`.

**Why "blocked" must never look like "empty":** if a 403 were treated as "no new jobs", a blocked source would look healthy forever. `run_scout()` in `harness/handlers.py` records `blocked`, `error`, `empty` or `ok` in `source_state` on every run, and `GET /api/health` shows it.

---

## 6. Hard filters: the cheap checks before scoring

File: `agents/nana_agents/pipeline/filters.py`, called by `prepare()` in `pipeline/store.py`

`prepare()` is a pure function. It checks three things, in this order:

1. **Title**: an excluded word such as Senior, Lead, Manager or Intern, matched as a whole word. "Staffing Coordinator" is kept because "staff" does not match "staffing".
2. **Location**: is the job open to someone in India?
3. **Experience**: does the description ask for more than `max_required_years` (3)?

A job that fails a check is still stored, with the reason in `jobs.filtered_out`, for example `title: 'Senior'` or `location: not open to India (United States)`. You can always audit what was hidden and why.

### Location eligibility

```python
texts = [text for text in (*restrictions, location or "") if text and text.strip()]
if not texts:
    return "unknown"
if any(_word_pattern(tuple(eligible_terms)).search(text) for text in texts):
    return "eligible"
if restrictions:
    return "ineligible"
leftover = _REMOTE_WORDS.sub("", location or "").strip(_PLACE_PUNCTUATION)
return "ineligible" if leftover else "unknown"
```

**Line by line**

- `[x for x in ... if ...]` is a list comprehension: a compact loop that builds a list.
- `(*restrictions, location or "")`: `*` unpacks the restriction tuple into a new tuple and adds the location at the end. `location or ""` turns `None` into an empty string.
- `if text and text.strip()` drops empty and whitespace-only texts.
- `any(... for text in texts)` is `True` as soon as one text names an eligible place, such as India, an Indian city, Worldwide or APAC. The search stops at the first hit.
- `tuple(eligible_terms)`: `_word_pattern` is cached with `@lru_cache`, and a cache key must be hashable. A list is not hashable; a tuple is.
- `if restrictions: return "ineligible"`: the source listed explicit allowed countries and none matched.
- The last two lines remove words like "Remote" or "Hybrid" and punctuation. If anything is left ("Remote - Germany" leaves "Germany"), another place was named, so the job is ineligible. If nothing is left (just "Remote"), the answer is honestly `unknown`.

**Why three answers instead of two:** "Remote" alone does not tell you whether India is allowed. Calling it eligible would flood the review list with US-only jobs. Calling it ineligible would hide real chances. `unknown` jobs stay in the review list, and the LLM step can read the description to decide.

The test list includes `("Indianapolis, Indiana", ..., "ineligible")`. The word "india" must match as a whole word, or every job in Indiana would look Indian.

---

## 7. The keyword score

File: `agents/nana_agents/pipeline/keyword_score.py`, terms in `config/search_profile.json`

```python
re.compile(r"(?<!\w)(?:" + "|".join(term.patterns) + r")(?!\w)", re.IGNORECASE)
```

- `(?<!\w)` is a negative lookbehind: "not preceded by a letter, digit or underscore".
- `(?!\w)` is a negative lookahead: "not followed by one".
- `(?:a|b|c)` is a group that matches any one of the alternatives without capturing it.
- `re.IGNORECASE` makes `apex` match `Apex` and `APEX`.

**Why lookarounds instead of `\b`:** `\b` means "a word character on one side and a non-word character on the other". For a term that ends in a symbol, like `C++` or `Node.js`, there is no such boundary after the last symbol, so `\bC\+\+\b` never matches "C++ developer". The lookarounds say what we actually mean: the term must not be glued to other letters. That is also why "React" does not match inside "reactive" (`test_keyword_score_needs_whole_words`).

The math, using the test case "Salesforce CPQ Developer":

- Each matched term earns its weight. A term in the title earns double.
- Salesforce (weight 3) and CPQ (3) are in the title: 3 × 2 + 3 × 2 = 12 points.
- LWC, Apex and SOQL (3 each) are only in the description: 9 points.
- 21 points out of a target of 24: `round(100 * min(21, 24) / 24) = round(87.5) = 88`.

`min(points, target)` caps the score at 100, so a job that lists every skill does not score 140.

**Why a keyword score at all, when we have an LLM:** it is instant, free and explainable (`matched` lists every hit). The local LLM is slow, so only jobs scoring 40 or more are sent to it. The keyword score cannot tell a Salesforce admin role from a developer role; that is the LLM's job.

---

## 8. Storing jobs: dedupe, one transaction per posting

File: `agents/nana_agents/pipeline/store.py`

```python
for posting in postings:
    job = prepare(posting, profile)
    with conn.transaction():  # one posting = one transaction: a bad row cannot undo the good ones
        inserted = _insert_job(conn, job, company_id)
        if inserted is None:
            conn.execute("UPDATE jobs SET last_seen_at = now() WHERE url_hash = %s", (job.url_hash,))
            stats.seen_again += 1
            continue
        ...
```

- `with conn.transaction():` opens a transaction. It commits when the block ends normally and rolls back if an exception escapes it. `with` is Python's "set up, run, always clean up" statement.
- `continue` jumps to the next posting.

The insert does the dedupe inside the database:

```sql
INSERT INTO jobs (...)
VALUES (...,
    (SELECT id FROM jobs WHERE dedupe_key = %(dedupe_key)s AND duplicate_of IS NULL
     ORDER BY first_seen_at LIMIT 1),
    ...)
ON CONFLICT (url_hash) DO NOTHING
RETURNING id, duplicate_of
```

- `url_hash` is a SHA-256 of the canonical URL, with tracking parameters like `utm_source` removed and the host lowercased (`text.py`). It is `UNIQUE`, so the same link is stored once.
- `ON CONFLICT (url_hash) DO NOTHING` returns no row when the job already exists. `_insert_job` turns that into `None`, and the caller just refreshes `last_seen_at`.
- The subquery fills `duplicate_of`: the first job with the same company, title and location from any source. The review list hides duplicates, so a job posted on three boards shows up once.

**Why one transaction per posting rather than one for the whole page:** one bad row (say, a value that violates a constraint) only loses that row. With one big transaction, a single bad posting would throw away the 99 good ones.

**Why `INSERT ... ON CONFLICT` instead of "SELECT, then INSERT if missing":** the two-step version has a race. Two workers could both see "missing" and both insert. `ON CONFLICT` is one atomic step.

---

## 9. The LLM client: treat model output as untrusted input

Files: `agents/nana_agents/llm/client.py`, `llm/fit.py`

The client speaks the OpenAI-compatible protocol, which llama.cpp, LM Studio, Ollama, vLLM and most cloud providers all serve. Changing models is a `.env` change, not a code change (decision D7).

```python
for _attempt in range(2):
    response = self._client.chat.completions.create(model=self._model, temperature=0, messages=messages, **extra)
    content = (response.choices[0].message.content or "").strip()
    try:
        return schema.model_validate_json(_CODE_FENCE.sub("", content))
    except ValidationError as exc:
        last_error = exc.errors()[0]["msg"] if exc.errors() else str(exc)
        messages += [
            {"role": "assistant", "content": content},
            {"role": "user", "content": f"That reply was not valid ({last_error}). Reply again with only the JSON object."},
        ]
raise LLMOutputError(f"model {self._model!r} returned invalid JSON twice: {last_error}")
```

**Line by line**

- `range(2)`: at most two tries. `_attempt` starts with an underscore because the loop never reads it.
- `temperature=0`: the most predictable output. Scoring should not be creative.
- `**extra` unpacks a dict into keyword arguments. It adds `response_format` only when the server supports it.
- `... or ""` handles a reply whose content is `None`.
- `_CODE_FENCE.sub("", content)` removes Markdown code fences, which many models add around JSON.
- `schema.model_validate_json(...)` parses the JSON and checks it against the Pydantic model in one step. For `FitScore` that means `score` must be an integer from 0 to 100, and `role_family` must be one of four exact values.
- On failure, the bad reply and the exact error go back to the model, and it gets one more try.
- After two failures it raises `LLMOutputError`. The task fails visibly. A guessed score is never stored.

**Why validate so strictly:** a model can return text that looks right but has the wrong shape, an out-of-range number or a made-up category. Code downstream (sorting, filters, the UI) trusts the stored score. Validating at the door is the only place to catch it.

**The three JSON modes** (`NANA_LLM_RESPONSE_FORMAT`):

| Mode | What the server does | When to use |
|---|---|---|
| `json_schema` | Constrains generation to our exact schema | Best. llama.cpp supports it. |
| `json_object` | Guarantees some JSON object, any shape | When `json_schema` is rejected. |
| `none` | Nothing; the schema is pasted into the prompt | Last resort. |

`uv run nana llm-check` tries them in that order against your real server and tells you which one to set.

**Not verified yet:** your model on port 8080 is on your machine, and this build container cannot reach it. The LLM tests run against a stub server that speaks the same protocol. They prove the protocol handling, not the quality of your model's scores. Run `llm-check` on your machine first; turn on `NANA_LLM_ENABLED=true` only after it passes.

---

## 10. The Node API in Angular terms

NestJS borrowed Angular's ideas on purpose, so most of it will look familiar:

| Angular | NestJS | In Nana |
|---|---|---|
| `@NgModule` | `@Module` | `AppModule.forRoot(config)` in `app.module.ts` |
| `@Injectable()` service | `@Injectable()` provider | `JobsService`, `DbService`, `DiscoveryService` |
| Constructor injection | Constructor injection | `constructor(private readonly db: DbService)` |
| `InjectionToken` | A `Symbol` plus `@Inject(token)` | `APP_CONFIG` in `config.ts` |
| Component (renders UI) | Controller (answers HTTP) | `JobsController` |
| Pipe (transforms a value in a template) | Pipe (validates or transforms request input) | `ZodPipe` |
| `ngOnInit` / `ngOnDestroy` | `onApplicationBootstrap` / `onApplicationShutdown` | `SchedulerService` |

One request, end to end:

```
POST /api/jobs/:id/decision
  ↓  Express receives it and parses the JSON body
  ↓  ZodPipe validates :id (must be a UUID) and the body (decision must be approve or reject)
  ↓  JobsController.decide()  only HTTP concerns: route, status code, which service method to call
  ↓  JobsService.decide()     the rules: transaction, state machine, audit event
  ↓  DbService.transaction()  BEGIN ... COMMIT or ROLLBACK
  ↓  PostgreSQL
```

**Why the rules live in the service, not the controller:** the controller is one way in. Later, the Telegram bot or an autonomy rule (design §2.6) will approve jobs too. If they all call `JobsService.decide()`, the state-machine check and the audit event can never be skipped.

Things in the TypeScript that may be new:

- `constructor(private readonly db: DbService) {}` is a **parameter property**. It declares a field `db`, assigns it, and `readonly` stops anyone from reassigning it later. Nest sees the type `DbService` and passes in the one shared instance.
- How Nest knows the type at runtime: TypeScript types normally vanish when compiled. With `"emitDecoratorMetadata": true` in `tsconfig.json`, the compiler records constructor parameter types for decorated classes, and the `reflect-metadata` import (`src/app.ts`) lets Nest read them. Interfaces still vanish, which is why the config object needs a token: `@Inject(APP_CONFIG) config: AppConfig`.
- `import { DbService } from "../db/db.service.js"` points at a `.js` file from a `.ts` file. Nest 12 ships as ES modules, so the API is an ES module project (`"type": "module"`). Node's ES module loader needs the real file name, and TypeScript compiles `db.service.ts` to `db.service.js` without rewriting import paths, so we write the name the file will have at runtime.
- `import { type AppConfig }` marks an import as type-only, so the compiler drops it from the JavaScript output.
- `z.infer<typeof listJobsQuerySchema>` derives a TypeScript type from the zod schema, so validation and types cannot drift apart.

### ZodPipe: validation at the boundary

```ts
transform(value: unknown): z.output<S> {
  const result = this.schema.safeParse(value);
  if (!result.success) {
    throw new BadRequestException({ message: "Invalid request", issues: ... });
  }
  return result.data;
}
```

- `unknown` is the honest type for anything that comes from outside. Unlike `any`, TypeScript will not let you use it until you have checked it.
- `safeParse` returns `{ success: true, data }` or `{ success: false, error }` instead of throwing, so we decide what the error looks like.
- `BadRequestException` becomes an HTTP 400 with our body, which names every problem, for example `view` and `limit` in `GET /api/jobs?view=everything&limit=500`.
- `result.data` is cleaned and typed. `minScore=40` in a URL arrives as the string `"40"`, and `z.coerce.number()` turns it into the number 40.

**Why validate at the edge:** after the pipe, the service can trust its input. Without it, `limit=999999` would ask PostgreSQL for a million rows, and `id=abc` would reach PostgreSQL and come back as a 500 error instead of a clear 400.

---

## 11. Approving a job: the decision transaction

File: `apps/api/src/jobs/jobs.service.ts`

```ts
async decide(jobId: string, body: DecisionBody): Promise<DecisionResult> {
  const to: ApplicationStatus = body.decision === "approve" ? "approved" : "rejected";
  return this.db.transaction(async (tx) => {
    const job = await tx.query("SELECT 1 FROM jobs WHERE id = $1", [jobId]);
    if (job.rowCount === 0) throw new NotFoundException(`Job ${jobId} not found`);

    await tx.query("INSERT INTO applications (job_id) VALUES ($1) ON CONFLICT (job_id) DO NOTHING", [jobId]);
    const { rows } = await tx.query<{ id: string; status: ApplicationStatus }>(
      "SELECT id, status FROM applications WHERE job_id = $1 FOR UPDATE",
      [jobId],
    );
    ...
    const from = application.status;
    if (from === to) return { jobId, status: to, previousStatus: from, changed: false };
    const problem = transitionError(from, to);
    if (problem) throw new ConflictException(problem);

    await tx.query(`UPDATE applications SET status = $2, decided_at = now(), notes = COALESCE($3, notes), ...`, ...);
    await tx.query(`INSERT INTO application_events (...) VALUES ($1, $2, $3, 'user', $4)`, ...);
    return { jobId, status: to, previousStatus: from, changed: true };
  });
}
```

**Line by line**

- `condition ? a : b` is the conditional (ternary) operator: `a` if the condition is true, else `b`.
- `===` is strict equality. It never converts types, unlike `==`, where `0 == ""` is true.
- `async (tx) => { ... }` is an arrow function that returns a Promise. `DbService.transaction()` runs it between `BEGIN` and `COMMIT`. If it throws, `ROLLBACK` undoes everything it did.
- `await` pauses this function until the query finishes, without blocking other requests.
- `SELECT 1 FROM jobs ...`: we only need to know whether the job exists. `rowCount === 0` gives a 404.
- `INSERT ... ON CONFLICT (job_id) DO NOTHING`: the first decision on a job creates its application row; later decisions reuse it.
- `FOR UPDATE` locks that application row until the transaction ends. A second decision on the same job, from a double click or another tab, waits here instead of racing.
- `const { rows } = ...` is destructuring: it takes the `rows` property out of the result object.
- `if (from === to)` makes a repeated decision a harmless no-op. A double click is not an error.
- `transitionError(from, to)` checks the move against the state machine. An illegal move, like rejecting after you submitted, becomes a 409 Conflict with a sentence that says what is allowed instead.
- `COALESCE($3, notes)` returns the first value that is not NULL, so a decision without notes keeps the earlier notes. Blank notes (`"   "`) are turned into "no notes" by the schema, so they cannot wipe earlier notes either. A test covers this.
- The `application_events` row is the audit trail: who changed what, when, from which status to which.

**Why one transaction:** the status change and its audit event must both happen or neither. Without a transaction, a crash between the two statements would leave a status change nobody can explain.

### The state machine (`state-machine.ts`)

```ts
const NEXT: Readonly<Record<ApplicationStatus, readonly ApplicationStatus[]>> = {
  pending_review: ["approved", "rejected"],
  approved: ["tailoring", "rejected"], // you can change your mind until work starts...
  rejected: ["approved"], // ...in both directions
  ...
  closed: [],
};
```

- `Record<K, V>` is an object type with exactly the keys `K`, each holding a `V`. Because `K` is the union of all 13 statuses, TypeScript refuses to compile if a status is missing from the table.
- `Readonly<...>` and `readonly ...[]` stop code from changing the table at runtime.
- `as const` on `APPLICATION_STATUSES` keeps the exact strings as literal types instead of widening them to `string`. That is what lets `(typeof APPLICATION_STATUSES)[number]` produce the union `"pending_review" | "approved" | ...`.

**Why a table instead of if/else chains:** the rules can be read at a glance, and tested as data. One test walks the graph and checks that every status is reachable from `pending_review`. Another reads the SQL migration and checks that the database `CHECK` list has exactly the same 13 statuses, so TypeScript and SQL cannot drift apart.

**One change from the design doc:** `approved ↔ rejected` is allowed until tailoring starts, so you can undo a mis-click. Everything else matches §11.2.

---

## 12. How the tests prove all this

| Suite | Count | Runs against | Proves |
|---|---|---|---|
| `agents/tests/test_scouts.py` | 19 | Real responses recorded 2026-11-06 | Every adapter maps fields correctly, skips bad items, and keeps unknowns unknown. The HTTP client maps 403, 404 and 5xx correctly. |
| `agents/tests/test_filters_and_scoring.py` | 32 | Pure functions | Location rules, experience parsing, whole-word matching, URL cleaning, Markdown. |
| `agents/tests/test_queue.py` | 9 | Real PostgreSQL | Idempotent enqueue, priority order, `SKIP LOCKED` with two connections, back-off, dead tasks, the reaper, worker outcomes. |
| `agents/tests/test_store.py` | 9 | Real PostgreSQL | Running a source twice stores each job once, filtered jobs keep their reason, cross-source duplicates are linked, only promising jobs go to the LLM, blocked is not recorded as empty. |
| `agents/tests/test_llm_client.py` | 8 | A stub OpenAI-style server on 127.0.0.1 | Schema validation, one repair retry, fallback from `json_schema`, an unreachable server, JD truncation, and the full score task. |
| `apps/api/test/*.test.ts` | 24 | Pure functions + the real API on a random port + real PostgreSQL | State machine, schedule windows, config errors, health, review list order and filters, approve and reject, 400, 404 and 409 answers, the manual run, and the scheduler's pile-up guard. |

Python: 77 tests. Node: 24 tests. All pass.

```bash
# The database tests need a throwaway database. Never point this at your real one: the schema is wiped first.
docker compose -f infra/docker-compose.yml exec postgres createdb -U nana nana_test
export NANA_TEST_DATABASE_URL=postgresql://nana:nana_dev_only@127.0.0.1:5433/nana_test

cd agents && uv run pytest -q
cd apps/api && npm test
```

Run the two suites one after the other, not at the same time: both reset the same test database. Without `NANA_TEST_DATABASE_URL`, the database tests are skipped and the pure tests still run.

**Why real PostgreSQL instead of mocks:** the risky parts are SQL behaviours: `SKIP LOCKED`, `ON CONFLICT`, `NOT EXISTS`, `GREATEST` ignoring NULLs, `FOR UPDATE`. A mock would only test that we called the mock the way we expected. A real database tests what the database actually does.

**Why fixtures from real responses:** sources have quirks you would never invent. Remote OK's first array element is a legal notice, not a job. Himalayas' `locationRestrictions` is often empty, which means unknown, not worldwide. Greenhouse escapes its HTML twice. Each quirk has a test.

---

## 13. Try it yourself

Small exercises, easiest first. Each one teaches one piece.

1. **See the filters at work without storing anything.**
   `uv run nana scout himalayas_search --dry-run --show 30` prints each job with its filter reason or its keyword score.
2. **Change a rule and watch the result move.** In `config/search_profile.json`, change `max_required_years` from 3 to 4, then run the dry run again. Jobs asking for "4+ years" come back. (In the first real run, 17 jobs were hidden by the experience rule.)
3. **Add a skill.** Add a term such as `{"name": "Agentforce", "weight": 2, "patterns": ["agentforce"]}`, run the dry run, and watch scores change. Bump `profile_version` when you change scoring for real, so old and new scores never mix.
4. **Watch a company's own job board.** `uv run nana company add https://job-boards.greenhouse.io/<company>` (Lever and Ashby links work too). With the API running, the scheduler queues a `discover.ats` task for it within a minute.
5. **Write a test.** Add the case `("Remote - LATAM", (), "ineligible")` to `test_location_eligibility`, run `uv run pytest -q`, and read why it passes (rule 3 in section 6).
6. **Break it on purpose.** Delete `SKIP LOCKED` from `CLAIM_SQL`, run `uv run pytest -q -k two_workers` (with `NANA_TEST_DATABASE_URL` set, see section 12, or the test is skipped), read the `LockNotAvailable` error, then put it back. A test that cannot fail proves nothing; this is how you check that one can.
7. **Use the API.** Approve a job:
   `curl -X POST http://127.0.0.1:3000/api/jobs/<id>/decision -H "content-type: application/json" -d '{"decision":"approve"}'`
   Then reject it, then try approving after setting its status to `submitted` in `psql`, and read the 409 message.

---

## 14. Known limits and what comes next

Found in the first real run:

- **The same job under two company names is not linked.** "Salesforce Developer | Offshore" came from both "Photon" and "Photon Interactive UK". The dedupe key uses the company name as written.
- **Location hints inside titles are not read.** "Web Developer ... (U.S. Based, Remote Contractor)" is `unknown`, because the location field was empty.
- **The keyword score cannot tell roles apart.** "Salesforce Administrator - Billing" scored 46, like a developer role. The LLM score fixes this (`role_family`).
- **Job pages refuse automated clients.** Himalayas' web pages answer 403 to scripts, so Nana uses only its API. The links are for you to open in your browser.

By design, for now:

- The API has no login, so it listens on 127.0.0.1 only. Do not change `API_HOST` to `0.0.0.0` before Phase 1 adds authentication.
- Done tasks stay in the `tasks` table forever. That is a few hundred rows a day, which is fine for months; a cleanup job comes later.
- Scores from every `profile_version` are mixed in the review list. Rescoring after a profile change comes with Phase 1.
- Never edit an applied migration. Add `0002_...sql` instead.

Next (Phase 1): the Angular review screen, a daily Telegram digest, LinkedIn and Naukri alert emails through Gmail (read-only OAuth), your list of target companies, and LLM scoring switched on after `llm-check` passes on your machine.
