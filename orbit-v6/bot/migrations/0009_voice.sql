-- ORBIT 4.0 Phase 1: Telegram voice notes.
-- Additive only; existing rows untouched.
--
-- Retention policy (spec): audio bytes are NEVER stored — this table holds
-- metadata + transcript only. Raw recordings live transiently in Worker
-- memory during transcription and are discarded. Transcripts persist so the
-- conversation history (messages table) stays auditable.

CREATE TABLE voice_notes (
  id             TEXT PRIMARY KEY,       -- orbit-voice-NNNN (counters key 'voice')
  message_id     INTEGER NOT NULL,       -- telegram message id (audit)
  chat_id        INTEGER NOT NULL,
  user_id        INTEGER NOT NULL,
  file_id        TEXT NOT NULL,          -- telegram file reference, not the bytes
  file_unique_id TEXT NOT NULL UNIQUE,   -- dedup: one processing run per file
  status         TEXT NOT NULL DEFAULT 'queued',
                                     -- queued | processing | done | failed | rejected
  duration_sec   INTEGER,                -- reported by telegram (seconds)
  mime           TEXT,                   -- reported content type
  size_bytes     INTEGER,                -- reported size (actual checked too)
  transcript     TEXT,                   -- set only when status='done'
  language       TEXT,                   -- detected by the STT provider
  error          TEXT,                   -- rejection/failure detail (status != done)
  created_at     TEXT NOT NULL,
  processed_at   TEXT                    -- set when status reaches a terminal state
);

CREATE INDEX idx_voice_notes_status ON voice_notes (status);
CREATE INDEX idx_voice_notes_created ON voice_notes (created_at);
