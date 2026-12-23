-- 0001_init.sql: Phase 0 schema.
-- Jobs and their scores, your review decisions, the task queue shared by
-- Node and Python, and per-source run status.
-- Applied once, inside a transaction, by apps/api/scripts/migrate.mjs.
-- gen_random_uuid() is built into PostgreSQL 13+, so no extension is needed.

CREATE TABLE companies (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name            text NOT NULL,
  domain          text UNIQUE,
  size_band       text NOT NULL DEFAULT 'unknown'
                  CHECK (size_band IN ('large', 'mid', 'small', 'unknown')),
  ats_type        text CHECK (ats_type IN ('greenhouse', 'lever', 'ashby')),
  ats_slug        text,
  careers_url     text,
  active          boolean NOT NULL DEFAULT true,
  last_crawled_at timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (ats_type, ats_slug)
);

CREATE TABLE jobs (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id           uuid REFERENCES companies(id),
  company_name         text NOT NULL,
  source               text NOT NULL,
  external_id          text,
  canonical_url        text NOT NULL,
  url_hash             text NOT NULL UNIQUE,
  dedupe_key           text NOT NULL,
  duplicate_of         uuid REFERENCES jobs(id),
  title                text NOT NULL,
  location             text,
  remote_type          text NOT NULL DEFAULT 'unknown'
                       CHECK (remote_type IN ('remote', 'hybrid', 'onsite', 'unknown')),
  location_eligibility text NOT NULL DEFAULT 'unknown'
                       CHECK (location_eligibility IN ('eligible', 'ineligible', 'unknown')),
  experience_min       int,
  experience_max       int,
  description_md       text,
  posted_at            timestamptz,
  first_seen_at        timestamptz NOT NULL DEFAULT now(),
  last_seen_at         timestamptz NOT NULL DEFAULT now(),
  mass_hiring          boolean NOT NULL DEFAULT false,
  filtered_out         text,
  raw                  jsonb NOT NULL
);
CREATE INDEX jobs_dedupe_idx ON jobs (dedupe_key);
CREATE INDEX jobs_first_seen_idx ON jobs (first_seen_at DESC);

-- One row per (job, profile version, scorer). The keyword pre-score and the
-- LLM score live side by side, so neither overwrites the other.
CREATE TABLE job_matches (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id          uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  profile_version int  NOT NULL,
  scorer          text NOT NULL,
  score           int  NOT NULL CHECK (score BETWEEN 0 AND 100),
  result          jsonb NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id, profile_version, scorer)
);

CREATE TABLE applications (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id     uuid NOT NULL UNIQUE REFERENCES jobs(id) ON DELETE CASCADE,
  status     text NOT NULL DEFAULT 'pending_review' CHECK (status IN (
               'pending_review', 'approved', 'rejected', 'tailoring', 'resume_review',
               'ready_to_apply', 'filling', 'needs_input', 'ready_to_submit',
               'manual_required', 'submitted', 'interviewing', 'closed')),
  decided_at timestamptz,
  notes      text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Append-only audit trail: who moved an application, when, from what to what.
CREATE TABLE application_events (
  id             bigserial PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  from_status    text,
  to_status      text NOT NULL,
  actor          text NOT NULL CHECK (actor IN ('user', 'agent', 'system')),
  detail         jsonb,
  at             timestamptz NOT NULL DEFAULT now()
);

-- The queue Node writes to and Python workers claim from (FOR UPDATE SKIP LOCKED).
-- 'dead' means the task used up max_attempts and needs a human to look at last_error.
CREATE TABLE tasks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type            text NOT NULL,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  status          text NOT NULL DEFAULT 'queued'
                  CHECK (status IN ('queued', 'running', 'done', 'dead')),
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
CREATE INDEX tasks_running_idx ON tasks (locked_at) WHERE status = 'running';

-- Last outcome per source, so "blocked" is never confused with "no new jobs".
CREATE TABLE source_state (
  source          text PRIMARY KEY,
  last_run_at     timestamptz,
  last_status     text CHECK (last_status IN ('ok', 'empty', 'blocked', 'error')),
  last_error      text,
  last_item_count int,
  high_water_at   timestamptz,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
