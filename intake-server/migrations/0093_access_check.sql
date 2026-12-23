-- The last completed check of the user's InvenTree permissions. An unreachable InvenTree stores
-- nothing. The needed set names what was checked for, so a check for another set doesn't count.
ALTER TABLE access_session
  ADD COLUMN check_result text CHECK (check_result IN ('granted', 'denied', 'unusable')),
  ADD COLUMN check_missing text[] CHECK (cardinality(check_missing) <= 64),
  ADD COLUMN check_needed text CHECK (length(check_needed) BETWEEN 1 AND 64),
  ADD COLUMN check_started_at timestamptz,
  ADD COLUMN check_completed_at timestamptz,
  ADD CONSTRAINT access_session_check_whole CHECK (
    num_nonnulls(check_result, check_missing, check_needed, check_started_at, check_completed_at) IN (0, 5)
  ),
  ADD CONSTRAINT access_session_check_missing CHECK (
    check_result IS NULL OR (check_result = 'denied') = (cardinality(check_missing) > 0)
  );
