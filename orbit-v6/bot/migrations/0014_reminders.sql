-- ORBIT 5.0 Phase 2: reminders (one-time alarm-style + recurring, kept
-- internally distinct).
--
-- Why a separate table from schedules: schedules model availability and
-- events (what the day LOOKS like); reminders are delivery objects (wake me
-- at X, with buttons, retries and an exactly-once contract). Conflating them
-- would give every schedule alarm buttons and every reminder an exceptions
-- list — different lifecycles, different tables.
--
-- State model: pending -> delivering -> delivered -> completed
--   (+ cancelled, failed). Snooze/reschedule return delivered/pending to
--   pending with a new due_at. The claim (pending -> delivering) is an
--   atomic UPDATE ... WHERE status='pending' so duplicate scheduler runs
--   cannot double-send; 'delivering' only becomes 'delivered' after Telegram
--   accepts the message.
--
-- kind='once'  -> fired exactly once (sweep sends, then delivered).
-- kind='recurring' -> daily | weekdays | weekly:N; after delivery the sweep
--   recomputes the next due_at and returns the row to pending.
--   Recurring rows are NEVER selected by one-time expiry rules.
--
-- idempotency_key (chat|title|due_at) stops the same reminder being created
-- twice by a webhook redelivery or a repeated voice transcript.

CREATE TABLE IF NOT EXISTS reminders (
  id                TEXT PRIMARY KEY,          -- orbit-rem-NNNN (counters key 'rem')
  kind              TEXT NOT NULL DEFAULT 'once'
                                   CHECK (kind IN ('once','recurring')),
  title             TEXT NOT NULL,
  due_at            TEXT NOT NULL,             -- ISO 8601 UTC
  tz                TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  recurrence        TEXT,                      -- recurring only: daily | weekdays | weekly:<0-6>
  status            TEXT NOT NULL DEFAULT 'pending'
                                   CHECK (status IN
                                          ('pending','delivering','delivered',
                                           'completed','cancelled','failed')),
  chat_id           INTEGER NOT NULL,
  user_id           INTEGER NOT NULL,
  source            TEXT NOT NULL,             -- telegram:<id> | model:<id> | command
  idempotency_key   TEXT NOT NULL UNIQUE,
  delivery_attempts INTEGER NOT NULL DEFAULT 0,
  snooze_count      INTEGER NOT NULL DEFAULT 0,
  last_error        TEXT,
  delivered_at      TEXT,
  completed_at      TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reminders_due ON reminders(status, due_at);
CREATE INDEX IF NOT EXISTS idx_reminders_chat ON reminders(chat_id, status, due_at);
CREATE INDEX IF NOT EXISTS idx_reminders_kind ON reminders(kind, status, due_at);
