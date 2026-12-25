-- Go with AI: one row per press of the button on the Job Finder site.
-- The AI key is never stored here. It sits in a git-ignored file while the run works (see docs/go-with-ai.md).
CREATE TABLE auto_runs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status        text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'stopped', 'failed')),
  -- Why the run ended early, in words the site shows as they are.
  message       text,
  -- Which resume the run uses: cv/site/<resume_key>.txt holds its text.
  resume_key    text NOT NULL,
  resume_name   text NOT NULL,
  -- The profile the person checked on the site: headline, roles, skills, years.
  profile       jsonb NOT NULL,
  -- Name, email and phone Nana read from the resume, shown back so a wrong one is noticed.
  applicant     jsonb,
  max_jobs      int NOT NULL CHECK (max_jobs BETWEEN 1 AND 20),
  max_tokens    int NOT NULL CHECK (max_tokens BETWEEN 1000 AND 5000000),
  deadline_at   timestamptz NOT NULL,
  model         text NOT NULL,
  tokens_used   int NOT NULL DEFAULT 0,
  -- True when the server did not report usage at least once, so tokens_used is partly an estimate.
  tokens_estimated boolean NOT NULL DEFAULT false,
  ai_calls      int NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz
);
-- One run at a time: they share one laptop, one browser window and one AI budget.
CREATE UNIQUE INDEX auto_runs_one_running ON auto_runs ((true)) WHERE status = 'running';

-- The jobs the site sent, best match first, and what became of each.
CREATE TABLE auto_run_jobs (
  run_id         uuid NOT NULL REFERENCES auto_runs(id) ON DELETE CASCADE,
  position       int  NOT NULL,
  posting        jsonb NOT NULL,
  state          text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'working', 'prepared', 'skipped')),
  reason         text,
  fit_score      int,
  application_id uuid REFERENCES applications(id) ON DELETE SET NULL,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, position)
);

-- Which run prepared an application, so tailoring and filling use that run's resume.
ALTER TABLE applications ADD COLUMN auto_run_id uuid REFERENCES auto_runs(id) ON DELETE SET NULL;
