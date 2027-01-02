-- Nothing runs what DBOS took any more, and the tables can't tell a dispatch that failed there from
-- one still waiting. Starting one now could write to InvenTree long after it was asked for, so each
-- is left for the operator to resume or cancel. One DBOS never took stays queued for the runner.
UPDATE manual_dispatch SET state = 'interrupted', safe_code = 'dispatch_refused'
WHERE state = 'queued' AND command_id IN (
  SELECT command_id FROM outbox WHERE acked_at IS NOT NULL OR conflict_code IS NOT NULL
);
