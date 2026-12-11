-- ORBIT 4.0 Phase 2: device pairing, task ledger, approvals, audit log.
-- Additive only; existing rows untouched.
--
-- Security model (spec):
-- * device tokens are stored HASHED (sha256) — a DB leak cannot impersonate
--   a device; tokens are issued once at pairing and revocable from Telegram.
-- * tasks carry a server-computed category (READ/PREPARE/EXECUTE/SENSITIVE);
--   SENSITIVE tasks cannot run without an approval row bound to the EXACT
--   action + params, decided by the user, single-use, expiring.
-- * params_json is immutable after creation — an approval can never be
--   replayed against different parameters.

CREATE TABLE devices (
  id            TEXT PRIMARY KEY,        -- orbit-dev-NNNN
  name          TEXT NOT NULL,           -- user label ("laptop")
  token_hash    TEXT NOT NULL UNIQUE,    -- sha256(bearer token); raw token shown once
  status        TEXT NOT NULL DEFAULT 'active',  -- active | revoked
  platform      TEXT,                    -- reported by the daemon (e.g. win32)
  paired_at     TEXT NOT NULL,
  last_seen_at  TEXT,
  last_ip       TEXT
);

CREATE TABLE tasks (
  id            TEXT PRIMARY KEY,        -- orbit-task-NNNN
  device_id     TEXT REFERENCES devices(id),  -- target; NULL = any/none yet
  action        TEXT NOT NULL,           -- catalog key (see device.ts)
  params_json   TEXT NOT NULL,           -- immutable after creation
  category      TEXT NOT NULL,           -- READ | PREPARE | EXECUTE | SENSITIVE (server-computed)
  status        TEXT NOT NULL DEFAULT 'QUEUED',
    -- QUEUED | WAITING_FOR_DEVICE | WAITING_FOR_APPROVAL | RUNNING |
    -- VERIFYING | COMPLETED | FAILED | CANCELLED | EXPIRED
  reason        TEXT,                    -- why the action was requested
  requested_by  TEXT NOT NULL,           -- telegram:<id> | model:<user>
  chat_id       INTEGER,                 -- where approval/completion notices go
  result_json   TEXT,                    -- { output, verified, verify_detail }
  error         TEXT,
  attempts      INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  claimed_at    TEXT,
  completed_at  TEXT,
  expires_at    TEXT NOT NULL            -- sensitive: +30min, else +24h
);

CREATE INDEX idx_tasks_status ON tasks (status);
CREATE INDEX idx_tasks_created ON tasks (created_at);

CREATE TABLE approvals (
  id            TEXT PRIMARY KEY,        -- orbit-apr-NNNN
  task_id       TEXT NOT NULL UNIQUE,    -- exactly one approval per task
  status        TEXT NOT NULL DEFAULT 'pending',
                                        -- pending | approved | denied | expired
  action        TEXT NOT NULL,           -- echoed verbatim to the approver
  params_json   TEXT NOT NULL,           -- echoed verbatim; must equal the task's
  requested_at  TEXT NOT NULL,
  expires_at    TEXT NOT NULL,
  decided_at    TEXT,
  decided_by    TEXT                     -- telegram:<id>
);

CREATE INDEX idx_approvals_status ON approvals (status);

CREATE TABLE audit_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ts          TEXT NOT NULL,
  actor       TEXT NOT NULL,             -- telegram:<id> | device:<id> | system | model
  event       TEXT NOT NULL,             -- task_created | task_claimed | approved | denied |
                                         -- estop_on | estop_off | paired | revoked | ...
  task_id     TEXT,
  device_id   TEXT,
  detail      TEXT
);

CREATE INDEX idx_audit_ts ON audit_log (ts);
CREATE INDEX idx_audit_task ON audit_log (task_id);
