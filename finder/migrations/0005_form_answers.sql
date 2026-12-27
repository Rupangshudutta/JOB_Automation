-- Answers a person gave on application forms and wants to use again.

CREATE TABLE IF NOT EXISTS form_answers (
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  key        TEXT NOT NULL,                     -- the question without case, spaces and signs
  company    TEXT NOT NULL,                     -- empty when the answer is good for every employer
  question   TEXT NOT NULL,
  answer     TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, key, company)
) WITHOUT ROWID;
