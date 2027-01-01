-- A supplier part to add to an existing Part may be of a new supplier of the batch's settings,
-- which is a reference draft, where a new manufacturer is a catalogue draft.
ALTER TABLE capture_company_part_confirmation
  ADD COLUMN supplier_draft_id uuid,
  DROP CONSTRAINT capture_company_part_confirmation_check,
  ADD CONSTRAINT capture_company_part_confirmation_company_check
    CHECK(num_nonnulls(observation_id,draft_id,supplier_draft_id) = num_nonnulls(number)),
  ADD CONSTRAINT capture_company_part_confirmation_supplier_draft_check
    CHECK(supplier_draft_id IS NULL OR role='supplier'),
  ADD CONSTRAINT capture_company_part_confirmation_supplier_draft_fkey
    FOREIGN KEY(batch_id,supplier_draft_id) REFERENCES capture_reference_draft_identity(batch_id,draft_id);
