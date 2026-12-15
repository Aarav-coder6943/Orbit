-- ORBIT 5.1 Phase 1: dialogue state + proactive send log.
-- Additive only; no existing table or row is touched.
--
-- dialogue_state: one row per chat holding the SHORT-TERM interaction
-- layer — a pending question (or a reminder awaiting a time), the topic
-- label, the last proactive message we sent (for reply continuity) and the
-- most recent tool operations. v5.0 kept none of this structurally: it
-- lived only inside the 24-row message history, so a trimmed history or a
-- restart lost it (docs/v5.1-diagnosis.md §9).
--
-- Deliberately NOT stored here: casual sentences, free-form summaries,
-- anything the user said. This is pending state, not memory — expires_at
-- lets the sweep drop stale rows, and normalizeDialogue() re-validates the
-- JSON on every load regardless.
--
-- proactive_log: one row per proactive message actually sent, with its
-- category and trigger. Powers the frequency caps (max N casual check-ins
-- per week), the "already communicated?" duplicate check, and reply
-- continuity (which trigger the user is answering).

CREATE TABLE IF NOT EXISTS dialogue_state (
  chat_id     INTEGER PRIMARY KEY,
  state_json  TEXT NOT NULL,             -- DialogueState JSON (validated on load)
  updated_at  TEXT NOT NULL,             -- ISO 8601 UTC
  expires_at  TEXT                      -- ISO 8601 UTC; NULL = no hard expiry
);

CREATE TABLE IF NOT EXISTS proactive_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id     INTEGER NOT NULL,
  category    TEXT NOT NULL,             -- casual | project | discovery | operational | followup
  trigger     TEXT NOT NULL,             -- the real signal that justified the send (≤400 chars)
  sent_at     TEXT NOT NULL,             -- ISO 8601 UTC
  replied_at  TEXT                      -- set when the user's next message answers it
);

CREATE INDEX IF NOT EXISTS idx_proactive_chat ON proactive_log(chat_id, sent_at);
CREATE INDEX IF NOT EXISTS idx_proactive_cat ON proactive_log(category, sent_at);
