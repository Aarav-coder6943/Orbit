-- ORBIT 4.0 Phase 5 — automation execution records (GitHub Actions + n8n).
-- Additive only; safe alongside all existing tables.

CREATE TABLE automation_runs (
  id            TEXT PRIMARY KEY,           -- orbit-auto-0001
  kind          TEXT NOT NULL CHECK (kind IN ('github', 'github_event', 'n8n')),
  target        TEXT NOT NULL,              -- workflow file / event type / n8n webhook path
  external_id   TEXT,                       -- GitHub run id (resolved after dispatch)
  status        TEXT NOT NULL CHECK (status IN ('DISPATCHED', 'RUNNING', 'COMPLETED', 'FAILED')),
  conclusion    TEXT,                       -- GitHub conclusion or callback status
  request_json  TEXT NOT NULL,              -- sanitized request body (never secrets)
  detail        TEXT,
  chat_id       INTEGER NOT NULL,           -- where completion is announced
  requested_by  TEXT NOT NULL,
  dispatched_at TEXT NOT NULL,
  finished_at   TEXT,
  updated_at    TEXT NOT NULL
);

CREATE INDEX idx_automation_runs_open ON automation_runs (status, dispatched_at);
CREATE INDEX idx_automation_runs_recent ON automation_runs (dispatched_at DESC);
