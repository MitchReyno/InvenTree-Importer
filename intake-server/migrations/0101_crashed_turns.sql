-- Turns in a row that crashed by themselves; the runner fails the session at its limit. A turn that
-- ends any other way resets the count, except one stopped with its worker or cancelled.
ALTER TABLE agent_session
  ADD COLUMN crashed_turns integer NOT NULL DEFAULT 0 CHECK (crashed_turns >= 0);
