-- ORBIT 5.0 Phase 3: transcript confidence tiers.
-- Additive only; existing rows untouched (confidence stays NULL for them).
--
-- Stores the tier computed from the STT provider's quality metadata
-- (avg_logprob / compression_ratio / speech share) so low-confidence runs
-- are auditable after the fact. NULL = provider reported no metadata
-- (treated as medium by the gate: never block on absent information).

ALTER TABLE voice_notes ADD COLUMN confidence TEXT;
ALTER TABLE device_voice ADD COLUMN confidence TEXT;
