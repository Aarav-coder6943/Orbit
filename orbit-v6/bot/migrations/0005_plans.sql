-- ORBIT 3.0 Phase 1: adaptive day planner.
-- Plans are append-only and versioned: a revision supersedes, never overwrites.
-- Additive only — existing tables are untouched (safe, reversible by DROP).

CREATE TABLE IF NOT EXISTS plans (
  id           TEXT PRIMARY KEY,           -- orbit-plan-0001
  date         TEXT NOT NULL,              -- YYYY-MM-DD (IST) the plan is FOR
  version      INTEGER NOT NULL,           -- 1,2,3… per date
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded')),
  reason       TEXT,                       -- why this version exists (revision note)
  window_start TEXT,                       -- availability used (HH:MM)
  window_end   TEXT,
  notes        TEXT,                       -- plan-level assumption disclosures (newline-joined)
  source       TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  UNIQUE (date, version)
);

CREATE INDEX IF NOT EXISTS idx_plans_date ON plans(date, status);

CREATE TABLE IF NOT EXISTS plan_items (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  plan_id        TEXT NOT NULL REFERENCES plans(id),
  seq            INTEGER NOT NULL,         -- display order
  kind           TEXT NOT NULL CHECK (kind IN ('task', 'fixed')),
  record_id      TEXT,                     -- tasks: records.id; fixed: schedules.id
  title          TEXT NOT NULL,
  start_time     TEXT,                     -- HH:MM; NULL = not scheduled (honest gap)
  end_time       TEXT,
  effort_minutes INTEGER,
  priority       INTEGER,                  -- score captured at planning time
  band           TEXT,
  status         TEXT NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending', 'done', 'postponed', 'skipped')),
  note           TEXT,                     -- e.g. unscheduled reason, assumptions
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_planitems_plan ON plan_items(plan_id);
