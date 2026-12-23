-- Phase 3: answer memory and the form filler (design section 8). Nana fills the form; you click Submit.

-- The employer's application form, when the job's own link is an aggregator page (Himalayas, Remote OK...).
ALTER TABLE applications ADD COLUMN apply_url text;

-- Answers you gave once, reused on later forms. Matched by a hash of the normalized question text.
CREATE TABLE answers (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question_text text NOT NULL,
  question_hash text NOT NULL,
  answer        text NOT NULL,
  -- high: salary, notice, visa, relocation, EEO... Nana proposes the stored answer but asks before using it.
  sensitivity   text NOT NULL DEFAULT 'normal' CHECK (sensitivity IN ('normal', 'high')),
  -- Normalized company name for answers like "Why do you want to join X?"; null means any company.
  scope_company text,
  -- Answers that go stale (current CTC, notice period) are re-confirmed after this.
  expires_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz
);
CREATE UNIQUE INDEX answers_one_per_question_and_scope ON answers (question_hash, COALESCE(scope_company, ''));

-- Questions a form asked that Nana could not answer on its own. Answered ones count as your
-- confirmation for this application only (a sensitive answer is never reused silently elsewhere).
CREATE TABLE question_asks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id  uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  question_text   text NOT NULL,
  question_hash   text NOT NULL,
  kind            text NOT NULL,
  options         jsonb NOT NULL DEFAULT '[]',
  required        boolean NOT NULL,
  sensitivity     text NOT NULL DEFAULT 'normal' CHECK (sensitivity IN ('normal', 'high')),
  suggested_scope text NOT NULL DEFAULT 'global' CHECK (suggested_scope IN ('global', 'company')),
  company_key     text NOT NULL,
  expires_days    int,
  suggestion      text,
  reason          text NOT NULL,
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered')),
  answer          text,
  answer_id       uuid REFERENCES answers(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  answered_at     timestamptz,
  UNIQUE (application_id, question_hash),
  CHECK ((status = 'answered') = (answer IS NOT NULL))
);

-- One row per fill attempt: what Nana filled, from where, and what it left for you.
CREATE TABLE fill_runs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id  uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  ats             text,
  url             text NOT NULL,
  outcome         text NOT NULL CHECK (outcome IN ('needs_input', 'ready_to_submit', 'manual_required')),
  report          jsonb NOT NULL,
  screenshot_path text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX fill_runs_latest ON fill_runs (application_id, created_at DESC);
