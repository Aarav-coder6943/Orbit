-- ORBIT 6.0 Stage 1: structured interest profile (P1).
-- Additive only; the legacy `interests` topic tally is untouched (it keeps
-- feeding rankByInterests and /interests topic history).
--
-- interest_profile: one row per fixed category (7 total, seeded below).
--   base_weight     — the ORIGINAL profile, user-owned. Never changed by
--                     learning; only the user edits it (/interests base …).
--   learned_delta   — feedback-driven adjustment (save/explore/reject/ignore).
--                     Resettable (/interests reset); clamped in code.
--   effective       = clamp(base_weight + learned_delta, 0, 1) — computed,
--                     never stored, so a base edit is immediately visible.
--   source          — 'seed' (migration), 'user' (explicit edit), or
--                     'learning' (delta change), for auditability.
--
-- interest_events: append-only log of every feedback action, with the topic
-- it came from. Powers "why did my weights change?" and Stage 5's
-- discovery-feedback loop. Actions mirror the spec: save/explore/reject/
-- ignore, plus 'log' for plain topic tallies (delta 0 — a tally is not
-- feedback).

CREATE TABLE IF NOT EXISTS interest_profile (
  category       TEXT PRIMARY KEY,              -- fixed slug (see categories)
  base_weight    REAL NOT NULL DEFAULT 0,       -- user-owned, 0..1
  learned_delta  REAL NOT NULL DEFAULT 0,       -- feedback-driven, clamped
  updated_at     TEXT NOT NULL,                 -- ISO 8601 UTC
  source         TEXT NOT NULL DEFAULT 'seed'   -- seed | user | learning
);

CREATE TABLE IF NOT EXISTS interest_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  category    TEXT NOT NULL,
  topic       TEXT,                             -- source topic, may be NULL
  action      TEXT NOT NULL CHECK (action IN ('save','explore','reject','ignore','log')),
  delta       REAL NOT NULL,                    -- change applied (0 for 'log')
  created_at  TEXT NOT NULL                     -- ISO 8601 UTC
);

CREATE INDEX IF NOT EXISTS idx_interest_events_cat ON interest_events(category, created_at);

-- Seed the profile: AI, open source/agents/dev tools highest per the V6 spec.
-- INSERT OR IGNORE keeps re-application idempotent and never overwrites a
-- user-edited base weight.
INSERT OR IGNORE INTO interest_profile (category, base_weight, learned_delta, updated_at, source) VALUES
  ('ai-ml',               0.95, 0, '2026-12-27T00:00:00Z', 'seed'),
  ('software-engineering',0.90, 0, '2026-12-27T00:00:00Z', 'seed'),
  ('hardware',            0.65, 0, '2026-12-27T00:00:00Z', 'seed'),
  ('creative-tech',       0.60, 0, '2026-12-27T00:00:00Z', 'seed'),
  ('entrepreneurship',    0.55, 0, '2026-12-27T00:00:00Z', 'seed'),
  ('education',           0.50, 0, '2026-12-27T00:00:00Z', 'seed'),
  ('general',             0.35, 0, '2026-12-27T00:00:00Z', 'seed');
