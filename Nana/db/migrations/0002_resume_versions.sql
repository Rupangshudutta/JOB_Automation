-- Phase 2: one row per tailored resume draft for an application (design section 7).
-- content holds the renderable resume, and each bullet keeps its source text, so the review
-- screen can show the diff without reading your fact store. report is the code validator's verdict.
CREATE TABLE resume_versions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  version        int  NOT NULL CHECK (version >= 1),
  status         text NOT NULL CHECK (status IN ('draft', 'approved', 'failed')),
  content        jsonb,
  report         jsonb NOT NULL DEFAULT '{}'::jsonb,
  pdf_path       text,
  model          text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  approved_at    timestamptz,
  UNIQUE (application_id, version),
  -- A failed draft has no content to use; a usable one always has content.
  CHECK ((status = 'failed') = (content IS NULL))
);
