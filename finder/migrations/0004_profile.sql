-- What Nana knows about a person: the resume as checked facts, and their answers about skills.
-- The resume's file is never stored, only its text sorted into fields (src/agents/facts.ts).

CREATE TABLE IF NOT EXISTS profiles (
  user_id    TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  facts      TEXT NOT NULL,                     -- JSON, FactStore
  source     TEXT NOT NULL,                     -- sha256 of the text it was read from, to notice a newer resume
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;

-- One answer per skill, asked once and used for every later job.
CREATE TABLE IF NOT EXISTS skill_answers (
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  key        TEXT NOT NULL,                     -- one name for all spellings of the skill
  skill      TEXT NOT NULL,
  has        INTEGER NOT NULL,                  -- 1 yes, 0 no
  detail     TEXT,                              -- where it was used, in the person's own words
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
) WITHOUT ROWID;

-- What Nana worked out for one application, one row per kind (keywords, and later the resume, form answers and email).
-- Kept apart from `applications`, so that the list never has to load it.
CREATE TABLE IF NOT EXISTS application_data (
  user_id        TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  application_id TEXT NOT NULL,
  kind           TEXT NOT NULL,
  data           TEXT NOT NULL,                 -- JSON
  updated_at     INTEGER NOT NULL,
  PRIMARY KEY (user_id, application_id, kind)
) WITHOUT ROWID;
