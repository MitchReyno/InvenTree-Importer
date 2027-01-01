-- The record a Records Ask was written about and the Capture revision it was read at. Both are part
-- of the message's receipt identity, so a retry naming another record or revision is a conflict.
-- Nothing is backfilled, and no session is told them.
ALTER TABLE agent_session_inbox
  ADD COLUMN source_record_key text CHECK (length(source_record_key) BETWEEN 1 AND 256),
  ADD COLUMN source_capture_revision bigint CHECK (source_capture_revision > 0),
  ADD CONSTRAINT agent_session_inbox_source_check CHECK (
    (source_record_key IS NULL) = (source_capture_revision IS NULL)
    AND (source_record_key IS NULL OR expected_attempt_id IS NOT NULL));
