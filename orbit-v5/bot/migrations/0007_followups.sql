-- ORBIT 3.0 Phase 4: follow-up ledger.
-- Idempotency: UNIQUE(target_id, kind, day) means a given follow-up can be
-- sent at most once per target per day — no duplicate nudges, ever.

CREATE TABLE IF NOT EXISTS followups (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  target_id   TEXT NOT NULL,               -- records.id
  kind        TEXT NOT NULL,               -- overdue | due_today | drift | stale
  day         TEXT NOT NULL,               -- YYYY-MM-DD (IST)
  created_at  TEXT NOT NULL,
  UNIQUE (target_id, kind, day)
);

CREATE INDEX IF NOT EXISTS idx_followups_day ON followups(day);
