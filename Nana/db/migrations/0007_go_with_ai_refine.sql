-- Go with AI, second part: refine each resume to a target score, ask what the resume does not say,
-- and prepare an email to the hiring contact.

-- 'asking': the job wants skills the resume does not show. It waits for the person's answers on the site.
ALTER TABLE auto_run_jobs DROP CONSTRAINT auto_run_jobs_state_check;
ALTER TABLE auto_run_jobs ADD CONSTRAINT auto_run_jobs_state_check
  CHECK (state IN ('waiting', 'working', 'asking', 'prepared', 'skipped'));
-- The job's keywords, the resume's score before and after, and what is still missing (agents/.../tailoring/ats.py).
ALTER TABLE auto_run_jobs ADD COLUMN ats jsonb;
-- Goes up each time the person answers, so the same job can be queued again.
ALTER TABLE auto_run_jobs ADD COLUMN round int NOT NULL DEFAULT 0;
-- What became of the email to the hiring contact, in words the site shows as they are.
ALTER TABLE auto_run_jobs ADD COLUMN email_note text;

-- Skills the person told Nana about that their resume does not show, and ones they said they do not have.
-- Each is asked once. "person" is the resume's email address: a friend's resume never borrows your skills.
CREATE TABLE confirmed_skills (
  person     text NOT NULL,
  skill_key  text NOT NULL,
  skill      text NOT NULL,
  has        boolean NOT NULL,
  -- Where they used it, in their own words. Goes into the resume as written.
  detail     text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (person, skill_key)
);

-- An address can now also come from Hunter.io (with the person's own key) or be typed by the person.
ALTER TABLE contacts DROP CONSTRAINT contacts_found_in_check;
ALTER TABLE contacts ADD CONSTRAINT contacts_found_in_check CHECK (found_in IN ('jd_text', 'jsonld', 'hunter'));
ALTER TABLE contacts ADD COLUMN name text;

-- to_email '' means no address was found: the draft waits for the person to type one.
ALTER TABLE outreach_emails ADD COLUMN edited boolean NOT NULL DEFAULT false;
DROP INDEX outreach_one_open_draft_per_address;
CREATE UNIQUE INDEX outreach_one_open_draft_per_address ON outreach_emails (lower(to_email)) WHERE status = 'draft' AND to_email <> '';
