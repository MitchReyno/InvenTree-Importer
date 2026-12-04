-- A last-member restart waits for the old session's occupied slot to be released.
ALTER TABLE processing_lot_restart ADD COLUMN wait_for_attempt_id uuid
  REFERENCES processing_attempt(id) ON DELETE RESTRICT;
CREATE INDEX processing_lot_restart_reap ON processing_lot_restart(job_id, wait_for_attempt_id)
  WHERE wait_for_attempt_id IS NOT NULL;
