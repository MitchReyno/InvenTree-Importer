-- Turns in a row that ended interrupted: a crash or a worker interruption adds one, a turn that
-- settles finished, waiting for input or queued for its next message clears it, and an admission
-- timeout leaves it. The wake sweep stops at CRASHED_TURN_LIMIT; a fresh attempt starts at 0.
ALTER TABLE agent_session
  ADD COLUMN crash_streak integer NOT NULL DEFAULT 0 CHECK (crash_streak >= 0);
