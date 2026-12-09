-- One settled turn's redacted raw provider output, written after its settlement commits and
-- deleted 14 days later by the agent worker's sweep. No CHECK constraints and no jsonb: a refused
-- row would be quoted in the error, so size, state and shape are checked in the app.
CREATE TABLE agent_session_raw_output (
  attempt_id uuid NOT NULL REFERENCES agent_session(attempt_id),
  turn_count bigint NOT NULL,
  provider text NOT NULL,
  settled_state text NOT NULL,
  meta text NOT NULL,
  capture text NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (attempt_id, turn_count)
);
CREATE INDEX agent_session_raw_output_captured_at ON agent_session_raw_output (captured_at);
