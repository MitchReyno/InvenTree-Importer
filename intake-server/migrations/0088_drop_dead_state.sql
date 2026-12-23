-- Removes state no process writes. Nothing is backfilled: an attempt bound to a retired profile, or
-- a job at a removed stage, refuses the migration until its batch is wiped (docs/development.md).
DROP TABLE processing_dependency;
DROP FUNCTION require_processing_dependency_order();
DROP TABLE research_receipt;
DROP TABLE agent_session_drain_turn;
DROP TABLE agent_session_parked;
DROP TABLE agent_vm_drain_fence;

-- The lane row is only the actor's start, cancel and Start fresh lock. FOR UPDATE needs an UPDATE
-- privilege on some column, which is actor_id now; no row may change through it.
ALTER TABLE processing_lane DROP COLUMN attempt_id;
CREATE TRIGGER processing_lane_immutable BEFORE UPDATE ON processing_lane
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();

ALTER TABLE processing_job
  DROP CONSTRAINT processing_job_stage_check,
  ADD CONSTRAINT processing_job_stage_check CHECK (stage IN ('examine','research','images','inventory'));

ALTER TABLE processing_profile DISABLE TRIGGER processing_profile_immutable;
DELETE FROM processing_profile WHERE id IN (
  'synthetic-research/1','synthetic-research/2','restricted-research-stub/1',
  'native-agent/1','shared-vm-agent/2','shared-vm-agent/3'
);
ALTER TABLE processing_profile ENABLE TRIGGER processing_profile_immutable;
ALTER TABLE processing_profile
  DROP CONSTRAINT processing_profile_version_pair_check,
  ADD CONSTRAINT processing_profile_version_pair_check CHECK (
    (id IN ('native-agent/2','shared-vm-agent/1') AND handler_version='processing/5' AND tool_profile_version='native-session-tools/1' AND qualification='native_unverified')
    OR (id IN ('native-agent/3','shared-vm-agent/4') AND handler_version='processing/5' AND tool_profile_version='native-session-stage-tools/1' AND qualification='native_unverified')
    OR (id='synthetic-session/1' AND handler_version='processing/5' AND tool_profile_version='native-session-tools/1' AND qualification='fixture_only')
  );
