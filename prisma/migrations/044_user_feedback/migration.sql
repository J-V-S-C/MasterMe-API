CREATE TABLE IF NOT EXISTS user_feedback (
  id UUID PRIMARY KEY,
  owner_id UUID NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('GENERAL', 'QUESTION', 'SUMMARY', 'EXPLANATION', 'EXTRACTION')),
  rating SMALLINT NOT NULL CHECK (rating IN (-1, 1, 2, 3, 4, 5)),
  reason_tag TEXT NULL CHECK (
    reason_tag IS NULL OR reason_tag IN (
      'IRRELEVANT_QUESTION',
      'TOO_LONG',
      'BROKEN_TEXT',
      'WRONG_LANGUAGE',
      'UX_ISSUE',
      'BUG',
      'IDEA',
      'OTHER'
    )
  ),
  comment TEXT NULL CHECK (comment IS NULL OR char_length(comment) <= 1000),
  material_id UUID NULL REFERENCES study_materials(id) ON DELETE SET NULL,
  unit_id UUID NULL REFERENCES material_units(id) ON DELETE SET NULL,
  target_snippet TEXT NULL CHECK (target_snippet IS NULL OR char_length(target_snippet) <= 400),
  route_path TEXT NULL CHECK (route_path IS NULL OR char_length(route_path) <= 120),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_feedback_owner_created
  ON user_feedback (owner_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_user_feedback_target_rating
  ON user_feedback (target_type, rating, created_at DESC);
