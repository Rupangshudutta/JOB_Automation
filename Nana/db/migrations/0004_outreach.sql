-- Phase 4: HR outreach (design section 9). Addresses come only from the posting's own text.

-- Every application address found in a posting, with the sentence it came from as evidence.
CREATE TABLE contacts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id          uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  email           text NOT NULL,
  found_in        text NOT NULL DEFAULT 'jd_text' CHECK (found_in IN ('jd_text', 'jsonld')),
  sentence        text NOT NULL,
  domain_verified boolean NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id, email)
);

-- Drafts you send yourself from Gmail or your mail app. One open draft per address: when several
-- approved jobs share an address (mass hiring), they go in one email instead of several.
CREATE TABLE outreach_emails (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  to_email        text NOT NULL,
  subject         text NOT NULL,
  body            text NOT NULL,
  job_ids         uuid[] NOT NULL,
  domain_verified boolean NOT NULL,
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'skipped')),
  model           text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz,
  CHECK ((status = 'sent') = (sent_at IS NOT NULL))
);
CREATE UNIQUE INDEX outreach_one_open_draft_per_address ON outreach_emails (lower(to_email)) WHERE status = 'draft';
CREATE INDEX outreach_sent_at ON outreach_emails (sent_at) WHERE status = 'sent';

-- Jobs whose resume was approved before Phase 4 existed: look for a contact address once.
INSERT INTO tasks (type, payload, idempotency_key)
SELECT 'outreach.draft', jsonb_build_object('application_id', a.id::text), 'outreach.draft:' || a.id::text || ':backfill'
FROM applications a
WHERE a.status = 'ready_to_apply'
ON CONFLICT (idempotency_key) DO NOTHING;
