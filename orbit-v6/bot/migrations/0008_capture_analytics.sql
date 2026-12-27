-- ORBIT 3.0 Phase 5: smart capture classification + effort analytics.
-- Additive only, all columns nullable so existing rows stay valid.

ALTER TABLE records ADD COLUMN category TEXT;      -- idea | task | commitment |
                                                  -- project_update | interest |
                                                  -- memory | reference | capture
ALTER TABLE records ADD COLUMN basis TEXT;         -- 'explicit' (user stated) |
                                                  -- 'inferred' (model guessed)
ALTER TABLE plan_items ADD COLUMN actual_minutes INTEGER;  -- self-reported actual effort
