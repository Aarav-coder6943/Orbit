-- Phase 1: recurring schedules, exceptions, operating modes, cron idempotency.

CREATE TABLE IF NOT EXISTS schedules (
  id          TEXT PRIMARY KEY,              -- orbit-sched-0001…
  kind        TEXT NOT NULL CHECK (kind IN ('routine','event','availability')),
  title       TEXT NOT NULL,
  weekdays    TEXT,                          -- JSON [0..6], 0=Sun; NULL for one-off events
  date        TEXT,                          -- kind='event': YYYY-MM-DD
  start_time  TEXT,                          -- HH:MM IST, NULL = all day
  end_time    TEXT,
  starts_on   TEXT NOT NULL,                 -- YYYY-MM-DD; also the interval anchor
  ends_on     TEXT,                          -- YYYY-MM-DD or NULL = open-ended
  interval    INTEGER NOT NULL DEFAULT 1,    -- weeks between occurrences (routines)
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','cancelled')),
  source      TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_schedules_status ON schedules(status);

CREATE TABLE IF NOT EXISTS schedule_exceptions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  schedule_id TEXT,                          -- NULL = applies to the whole day
  date        TEXT NOT NULL,                 -- YYYY-MM-DD
  kind        TEXT NOT NULL CHECK (kind IN ('unavailable','cancelled')),
  note        TEXT,
  source      TEXT NOT NULL,
  created_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_schedexc_date ON schedule_exceptions(date);

CREATE TABLE IF NOT EXISTS operating_modes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,                  -- normal, exams, holidays, competitions…
  starts_on  TEXT NOT NULL,
  ends_on    TEXT,                           -- NULL = until changed
  active     INTEGER NOT NULL DEFAULT 1,     -- only one active at a time
  source     TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_modes_active ON operating_modes(active);

-- Idempotency ledger for scheduled jobs: one row per (job, IST day).
CREATE TABLE IF NOT EXISTS cron_runs (
  job    TEXT NOT NULL,                      -- briefing | discovery | …
  day    TEXT NOT NULL,                      -- YYYY-MM-DD (IST)
  ran_at TEXT NOT NULL,
  result TEXT,
  PRIMARY KEY (job, day)
);
