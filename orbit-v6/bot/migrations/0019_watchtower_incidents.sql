-- ORBIT 6.0 Stage 8: watchtower incident state (P7, plan decision D7).
-- Additive only. These columns throttle ALERTING, never monitoring: every
-- check keeps running on its interval regardless of incident_state (the
-- sweep only ever reads these columns to decide whether to notify).
--
--   incident_state      — 'ok' | 'failing' (incident open) |
--                         'rate_limited' (403/429 with ratelimit headers:
--                         log-only, NEVER an incident, never alerts).
--   incident_alerted_at — when the ONE incident alert went out; NULL once
--                         recovered or if the incident was never announced
--                         (single blips stay silent). A set value blocks
--                         all further alerts for this incident: recurrences
--                         are recorded in watch_runs only (D7: one alert
--                         per incident — this is the 403-repeat fix).
--   last_error_detail   — most recent failure reason, kept after recovery
--                         as history for /watch diag.
--   recovery_notified   — 1 after the single recovery notice is sent;
--                         reset to 0 when a new incident opens so every
--                         incident gets exactly one recovery notice.

ALTER TABLE monitors ADD COLUMN incident_state TEXT NOT NULL DEFAULT 'ok'
  CHECK (incident_state IN ('ok', 'failing', 'rate_limited'));

ALTER TABLE monitors ADD COLUMN incident_alerted_at TEXT;

ALTER TABLE monitors ADD COLUMN last_error_detail TEXT;

ALTER TABLE monitors ADD COLUMN recovery_notified INTEGER NOT NULL DEFAULT 0;
