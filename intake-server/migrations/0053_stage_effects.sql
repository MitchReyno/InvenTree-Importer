-- bench-effects-plan/3 under owned-fake-effects/3: a Part image, gaps fills and several stock
-- attachments per stock line. Earlier plan versions, their constraints and retained rows are unchanged.
ALTER TABLE executor_deployment DROP CONSTRAINT executor_deployment_capability_check;
ALTER TABLE executor_deployment ADD CONSTRAINT executor_deployment_capability_check CHECK(capability IN ('owned-fake-stock/1','owned-fake-media/1','owned-fake-effects/1','owned-fake-effects/2','owned-fake-effects/3'));
ALTER TABLE executor_supported_operation DROP CONSTRAINT executor_supported_operation_kind_check;
ALTER TABLE executor_supported_operation ADD CONSTRAINT executor_supported_operation_kind_check CHECK(kind IN ('create_part','parameter','manufacturer','supplier','part_attachment','create_stock','create_location','create_company','part_image','datasheet_fill','parameter_fill'));
-- A refused existing-Part write: the re-read just before it found the field no longer empty.
-- The read that found it is the evidence; nothing was sent, and the effect is never resumed.
CREATE TABLE executor_supported_conflict (
  intent_id uuid PRIMARY KEY REFERENCES executor_supported_result(intent_id),
  run_id uuid NOT NULL,
  operation_key uuid NOT NULL,
  reason text NOT NULL CHECK(reason IN ('image_present','datasheet_present','parameter_present','parameter_filled','parameter_missing')),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(intent_id,run_id,operation_key) REFERENCES executor_supported_intent(id,run_id,operation_key),
  UNIQUE(run_id,operation_key)
);
CREATE TRIGGER executor_supported_conflict_immutable BEFORE UPDATE OR DELETE ON executor_supported_conflict
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();
CREATE TRIGGER executor_supported_conflict_event AFTER INSERT ON executor_supported_conflict
  FOR EACH ROW EXECUTE FUNCTION manual_supported_projection_event();
