-- Each command is found by what it starts: an apply by its dispatch, a session's by its attempt.
DROP TABLE outbox;
ALTER TABLE command DROP COLUMN workflow_id, DROP COLUMN queue_name;
