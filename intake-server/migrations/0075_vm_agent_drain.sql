-- The cutover's drain fence: while an actor has a row, no `shared-vm-agent/3` attempt is created,
-- requeued or resumed on it. Never deleted; the first switched worker start stamps completed_at.
CREATE TABLE agent_vm_drain_fence (
  actor_id uuid PRIMARY KEY REFERENCES operator(id),
  set_at timestamptz NOT NULL DEFAULT now(),
  set_by text NOT NULL CHECK (set_by IN ('api', 'worker')),
  completed_at timestamptz CHECK (completed_at IS NULL OR completed_at >= set_at)
);
-- A queued `/3` attempt that can't run under the fence, kept with its input and inbox for the
-- upgrade: the claim refuses it and the drain's completion check doesn't count it.
CREATE TABLE agent_session_parked (
  attempt_id uuid PRIMARY KEY REFERENCES agent_session(attempt_id),
  reason text NOT NULL
    CHECK (reason IN ('paused', 'archived', 'inventory_gate', 'unstarted', 'startup_timeout')),
  parked_at timestamptz NOT NULL DEFAULT now()
);
