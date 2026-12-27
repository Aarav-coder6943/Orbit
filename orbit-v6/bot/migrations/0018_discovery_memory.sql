-- ORBIT 6.0 Stage 2: discovery memory (P9) with provenance split (D4).
-- Additive only; no existing table or row is touched.
--
-- D4 — provenance split: ORIGINAL source data lives in url/title/
-- published_at/source_name/extract; AI-generated fields live separately in
-- interpretation/relevance_reason (and stage/flags are classifier OUTPUT,
-- also AI-side). A reader can always tell what came from the source.
--
-- published_at is ONLY ever what the source itself provided — NULL means
-- "the source gave no date" (never invented, P2).
--
-- Dedupe (P8/P2): url_canonical (tracking params stripped) + content_hash
-- (normalized-title sha256, UNIQUE) let the same story from multiple sources
-- and across runs collapse to one row; research.ts additionally does a
-- title-similarity check against recent rows.
--
-- feedback/explored feed Stage 5's loop back into interest deltas.

CREATE TABLE IF NOT EXISTS discoveries (
  id                TEXT PRIMARY KEY,          -- orbit-discovery-NNNN (internal, D9)
  url               TEXT NOT NULL,             -- original URL, verbatim from source
  url_canonical     TEXT NOT NULL,             -- dedupe form (utm stripped, sorted query)
  title             TEXT NOT NULL,             -- source title, verbatim
  published_at      TEXT,                      -- source-provided ONLY; NULL = not given
  discovered_at     TEXT NOT NULL,             -- ISO 8601 UTC when ORBIT found it
  category          TEXT NOT NULL DEFAULT 'general',
  source_name       TEXT NOT NULL,             -- hackernews | google-news | github | huggingface | npm | rss
  extract           TEXT NOT NULL DEFAULT '',  -- original snippet from the source (D4)
  interpretation    TEXT,                      -- AI-written summary (D4, separate column)
  relevance_reason  TEXT,                      -- AI-written relevance note (D4)
  project           TEXT,                      -- associated project id or NULL (Stage 4/5)
  verification      TEXT NOT NULL DEFAULT 'single_source'
                    CHECK (verification IN ('confirmed','single_source','speculated')),
  stage             TEXT NOT NULL DEFAULT 'unknown'
                    CHECK (stage IN ('release','announcement','unknown')),
  flags             TEXT,                      -- JSON array of unsupported-claim snippets, NULL if none
  feedback          TEXT CHECK (feedback IS NULL OR feedback IN ('save','explore','reject','ignore')),
  explored          INTEGER NOT NULL DEFAULT 0,
  content_hash      TEXT NOT NULL UNIQUE,      -- sha256(normalized title)
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_discoveries_discovered ON discoveries(discovered_at);
CREATE INDEX IF NOT EXISTS idx_discoveries_canonical  ON discoveries(url_canonical);
CREATE INDEX IF NOT EXISTS idx_discoveries_category   ON discoveries(category);
