-- Phase 3: contextual memory (facts / assumptions / suggestions the user
-- can inspect, correct, delete) and the decision journal.

CREATE TABLE IF NOT EXISTS memory (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('fact', 'assumption', 'suggestion')),
  content     TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deleted')),
  corrected_from TEXT,             -- previous content when user corrects it
  source      TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS decisions (
  id           TEXT PRIMARY KEY,
  decided_on   TEXT NOT NULL,      -- YYYY-MM-DD (IST)
  decision     TEXT NOT NULL,
  rationale    TEXT,               -- why, in the user's words
  expected     TEXT,               -- expected outcome
  review_on    TEXT,               -- YYYY-MM-DD to revisit (explicit only)
  outcome      TEXT,               -- filled at review time
  reviewed_at  TEXT,
  source       TEXT NOT NULL,
  created_at   TEXT NOT NULL
);
