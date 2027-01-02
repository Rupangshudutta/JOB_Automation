-- Jobs that a company's own board did not list at its last good read. A job that is missing again at the next one is
-- closed, and leaves `jobs` (closeMissing in src/worker/db.ts). Empty on most days, so it has no index of its own.
-- To undo: DROP TABLE missing_jobs. Nothing else depends on it, and closed jobs then expire after 21 days as before.

CREATE TABLE IF NOT EXISTS missing_jobs (
  unit      TEXT NOT NULL,                      -- the ingest unit, one company board
  id        TEXT NOT NULL,                      -- jobs.id
  missed_at INTEGER NOT NULL,                   -- the first good read without it
  PRIMARY KEY (unit, id)
) WITHOUT ROWID;
