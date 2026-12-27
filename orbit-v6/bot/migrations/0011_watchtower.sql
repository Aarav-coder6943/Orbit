-- ORBIT 4.0 Phase 4 — watchtower engine (monitors + check history).
-- Additive only; safe to run alongside all existing tables.

CREATE TABLE monitors (
  id              TEXT PRIMARY KEY,            -- orbit-mon-0001
  chat_id         INTEGER NOT NULL,            -- who receives alerts
  type            TEXT NOT NULL CHECK (type IN ('url', 'price', 'github')),
  target          TEXT NOT NULL,               -- URL or owner/repo slug
  config_json     TEXT NOT NULL DEFAULT '{}',  -- {mode, threshold, cooldown_m}
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused')),
  interval_m      INTEGER NOT NULL DEFAULT 60, -- minimum minutes between checks
  last_hash       TEXT,                        -- baseline/change fingerprint (sha256 or price:…)
  last_state_json TEXT,                        -- last announced state (for display)
  last_alert_at   TEXT,                        -- per-monitor cooldown anchor (T12)
  last_check_at   TEXT,
  fail_streak     INTEGER NOT NULL DEFAULT 0,  -- consecutive failures
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

CREATE INDEX idx_monitors_sweep ON monitors (status, last_check_at);

CREATE TABLE watch_runs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  monitor_id  TEXT NOT NULL,
  checked_at  TEXT NOT NULL,
  outcome     TEXT NOT NULL,                   -- baseline | unchanged | changed | error
  announced   INTEGER NOT NULL DEFAULT 0,      -- 1 when a Telegram alert was sent
  detail      TEXT
);

CREATE INDEX idx_watch_runs_monitor ON watch_runs (monitor_id, checked_at DESC);
