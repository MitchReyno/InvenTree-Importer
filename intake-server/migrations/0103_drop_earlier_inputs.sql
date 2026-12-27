-- Only `/7` inputs and the typed proposals they lead to are read now. Nothing is backfilled: a
-- batch holding anything earlier refuses the migration until it is wiped (docs/development.md).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM processing_input
     WHERE convert_from(manifest_bytes,'UTF8')::jsonb->>'schema_version' IS DISTINCT FROM 'bench-intake-input/7'
  ) OR EXISTS (
    SELECT 1 FROM processing_proposal
     WHERE coalesce(convert_from(value_bytes,'UTF8')::jsonb->>'schema_version','bench-intake-proposal/1')
           LIKE 'bench-intake-proposal/%'
  ) THEN
    RAISE EXCEPTION 'earlier_processing_rows: stop the app and run pnpm dev:wipe-batches --write --yes'
      USING ERRCODE='23514';
  END IF;
END $$;

ALTER TABLE processing_job
  DROP CONSTRAINT processing_job_stage_check,
  ADD CONSTRAINT processing_job_stage_check CHECK (stage IN ('examine','research','images'));

ALTER TABLE processing_profile DISABLE TRIGGER processing_profile_immutable;
DELETE FROM processing_profile WHERE id IN ('native-agent/2','shared-vm-agent/1');
ALTER TABLE processing_profile ENABLE TRIGGER processing_profile_immutable;
ALTER TABLE processing_profile
  DROP CONSTRAINT processing_profile_version_pair_check,
  ADD CONSTRAINT processing_profile_version_pair_check CHECK (
    (id IN ('native-agent/3','shared-vm-agent/4') AND handler_version='processing/5' AND tool_profile_version='native-session-stage-tools/1' AND qualification='native_unverified')
    OR (id='synthetic-session/1' AND handler_version='processing/5' AND tool_profile_version='native-session-tools/1' AND qualification='fixture_only')
  );
