-- ORBIT 4.0 Phase 6: desktop voice utterances.
-- Additive only; existing rows untouched.
--
-- Why a separate table from voice_notes: device utterances carry the captured
-- pipeline reply (spoken back by the device) and an idempotency key instead
-- of Telegram message fields. Retrying POST /device/voice with the same
-- utterance id returns the stored result instead of re-running the pipeline.
--
-- Retention rule (spec, same as Phase 1): audio bytes are NEVER stored —
-- metadata, transcript and reply only. Recordings live transiently in Worker
-- memory during transcription and are discarded.

CREATE TABLE device_voice (
  id            TEXT PRIMARY KEY,        -- orbit-dvoice-NNNN (counters key 'dvoice')
  device_id     TEXT NOT NULL REFERENCES devices(id),
  utterance_id  TEXT NOT NULL UNIQUE,    -- client uuid; retries with it are idempotent
  status        TEXT NOT NULL DEFAULT 'queued',
                                     -- queued | done | failed
  duration_sec  REAL,
  size_bytes    INTEGER NOT NULL,
  transcript    TEXT,                    -- set when status='done' or on failed transcription
  language      TEXT,
  reply         TEXT,                    -- captured sendText replies (spoken by the device)
  task_ids      TEXT,                    -- JSON array of tasks created by this utterance
  error         TEXT,
  created_at    TEXT NOT NULL,
  processed_at  TEXT
);

CREATE INDEX idx_device_voice_created ON device_voice(created_at);
CREATE INDEX idx_device_voice_device ON device_voice(device_id, created_at);
