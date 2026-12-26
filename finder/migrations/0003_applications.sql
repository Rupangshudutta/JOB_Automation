-- One row per person and opening, from "found" to "applied" (states and moves: src/core/applications.ts).
-- The posting is copied in, because `jobs` drops a posting when its site closes it, and an application outlives that.
-- WITHOUT ROWID keeps a person's rows together, and a new row counts as one write instead of three.

CREATE TABLE IF NOT EXISTS applications (
  user_id        TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  id             TEXT NOT NULL,                 -- first 32 hex chars of sha256(opening key): one opening is one row
  state          TEXT NOT NULL DEFAULT 'review',
  score          INTEGER NOT NULL,
  matched        TEXT NOT NULL,                 -- JSON list of skill names
  missing        TEXT NOT NULL,                 -- JSON list of skill names
  title          TEXT NOT NULL,
  company        TEXT NOT NULL,
  location       TEXT,
  work_mode      TEXT NOT NULL,
  source         TEXT NOT NULL,
  credit_label   TEXT NOT NULL,
  credit_url     TEXT NOT NULL,
  url            TEXT NOT NULL,
  apply_url      TEXT NOT NULL,
  experience_min INTEGER,
  posted_at      INTEGER,
  description    TEXT NOT NULL,
  added_at       INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
) WITHOUT ROWID;

-- Every move of an application, so its whole way can be shown.
CREATE TABLE IF NOT EXISTS application_events (
  user_id        TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  application_id TEXT NOT NULL,
  number         INTEGER NOT NULL,              -- 1, 2, 3... within one application
  at             INTEGER NOT NULL,
  from_state     TEXT NOT NULL,
  to_state       TEXT NOT NULL,
  PRIMARY KEY (user_id, application_id, number)
) WITHOUT ROWID;
