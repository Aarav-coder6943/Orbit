-- ORBIT 3.0 Phase 2: project intelligence.
-- Additive only: milestones table + linking columns on records.
-- Existing rows are untouched (all new columns are nullable).

CREATE TABLE IF NOT EXISTS milestones (
  id          TEXT PRIMARY KEY,            -- orbit-ms-0001
  project_id  TEXT NOT NULL,               -- records.id of the project
  title       TEXT NOT NULL,
  due_date    TEXT,                        -- only ever user-stated
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'done')),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_milestones_proj ON milestones(project_id, status);

ALTER TABLE records ADD COLUMN milestone_id TEXT;  -- commitment → milestone
ALTER TABLE records ADD COLUMN parent_id TEXT;     -- subtask → parent task
ALTER TABLE records ADD COLUMN blocker TEXT;       -- user-stated blocker note
