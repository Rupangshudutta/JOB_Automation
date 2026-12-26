-- Accounts for Nana. Find jobs needs none of this and never reads it.
-- Rule: every table with a person's data has a user_id, and is listed in PERSONAL_TABLES (src/worker/nana/person.ts),
-- so that "Download my data" and "Delete my account" always cover it. A test checks both.
-- Every statement is idempotent, like 0001.

CREATE TABLE IF NOT EXISTS users (
  id           TEXT PRIMARY KEY,                -- 32 random hex characters
  google_sub   TEXT NOT NULL UNIQUE,            -- Google's own id for the account; an email address can change
  email        TEXT NOT NULL,
  name         TEXT NOT NULL,
  created_at   INTEGER NOT NULL,                -- epoch ms, as everywhere
  last_seen_at INTEGER NOT NULL
);

-- One row per signed-in browser. Only a hash of the cookie is stored, so this table cannot sign anyone in.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  seen_at    INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id);
