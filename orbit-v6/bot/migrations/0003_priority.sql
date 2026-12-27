-- Phase 2: explainable priority engine — user-stated metadata on records.
-- The engine NEVER invents these: absent columns = unknown = 0 contribution.

ALTER TABLE records ADD COLUMN importance INTEGER;        -- 1-5, user-stated
ALTER TABLE records ADD COLUMN effort_minutes INTEGER;    -- user-stated
ALTER TABLE records ADD COLUMN postpone_cost INTEGER;     -- 1-5, user-stated
ALTER TABLE records ADD COLUMN depends_on TEXT;           -- blocking record id

-- Cached score for fast ranking; recomputed on every set_priority call.
ALTER TABLE records ADD COLUMN priority_score INTEGER;
ALTER TABLE records ADD COLUMN priority_updated_at TEXT;
