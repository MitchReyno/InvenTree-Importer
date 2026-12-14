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
-- A `/3` turn claimed while the fence was set, and every later turn of the attempt: given no inbox
-- item, so items stay pending for the upgrade. A turn claimed before the fence keeps its delivery.
CREATE TABLE agent_session_drain_turn (
  attempt_id uuid PRIMARY KEY REFERENCES agent_session(attempt_id),
  turn bigint NOT NULL CHECK (turn > 0),
  claimed_at timestamptz NOT NULL DEFAULT now()
);
