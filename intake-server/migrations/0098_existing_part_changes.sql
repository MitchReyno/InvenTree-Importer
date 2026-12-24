-- A `/5` plan changes what an existing Part already has: a populated parameter's value, and a
-- manufacturer or supplier part of a company it has none of.
ALTER TABLE executor_supported_operation DROP CONSTRAINT executor_supported_operation_kind_check;
ALTER TABLE executor_supported_operation ADD CONSTRAINT executor_supported_operation_kind_check CHECK(kind IN ('create_part','parameter','manufacturer','supplier','part_attachment','create_stock','create_location','create_company','part_image','datasheet_fill','parameter_fill','link_stock_barcode','stock_attachment','stock_tags','create_category','create_template','create_category_link','create_manufacturer','parameter_change','add_manufacturer_part','add_supplier_part'));
-- Each re-reads what it expects just before its write. These say why it was never sent.
ALTER TABLE executor_supported_conflict DROP CONSTRAINT executor_supported_conflict_reason_check;
ALTER TABLE executor_supported_conflict ADD CONSTRAINT executor_supported_conflict_reason_check CHECK(reason IN ('image_present','datasheet_present','parameter_present','parameter_filled','parameter_missing','attribution_key_taken','attribution_conflict','attribution_key_unlinked','link_not_attributed','attachment_parent_missing','link_item_missing','part_missing','own_record_missing','tags_conflict','existing_value_changed','part_locked','parameter_value_refused','manufacturer_part_present','supplier_part_present','company_role_missing','part_not_purchaseable'));
-- A key parameter confirmation that replaces a value holds the parameter Review showed; one with
-- neither column fills an empty parameter. The latest row a template has, of either kind, stands.
ALTER TABLE capture_fill_confirmation
  ADD COLUMN expected_row_pk bigint CHECK(expected_row_pk>0),
  ADD COLUMN expected_data text CHECK(length(expected_data) BETWEEN 1 AND 500),
  ADD CONSTRAINT capture_fill_confirmation_expected_check
    CHECK((expected_row_pk IS NULL) = (expected_data IS NULL));
-- The manufacturer or supplier part the operator chose to add to the existing Part a lot uses: a
-- company InvenTree has, or for a manufacturer one of the batch's drafts, with its part number.
-- The latest row per lot, Part and role is the current one, and one with no company clears it.
-- Append-only; earlier rows stay as history.
CREATE TABLE capture_company_part_confirmation (
  id uuid PRIMARY KEY,
  batch_id uuid NOT NULL,
  lot_id uuid NOT NULL,
  part_pk bigint NOT NULL CHECK(part_pk>0),
  role text NOT NULL CHECK(role IN ('manufacturer','supplier')),
  observation_id uuid,
  draft_id uuid,
  number text CHECK(length(number) BETWEEN 1 AND 100),
  revision bigint NOT NULL CHECK(revision>0),
  actor_id uuid NOT NULL REFERENCES operator(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK(num_nonnulls(observation_id,draft_id) = num_nonnulls(number)),
  CHECK(draft_id IS NULL OR role='manufacturer'),
  UNIQUE(lot_id,part_pk,role,revision),
  FOREIGN KEY(batch_id,lot_id) REFERENCES capture_lot(batch_id,id),
  FOREIGN KEY(batch_id,observation_id) REFERENCES capture_observation(batch_id,id),
  FOREIGN KEY(batch_id,draft_id) REFERENCES capture_catalogue_draft_identity(batch_id,draft_id)
);
CREATE INDEX capture_company_part_confirmation_lot ON capture_company_part_confirmation(batch_id,lot_id,part_pk,role,revision DESC);
CREATE TRIGGER capture_company_part_confirmation_immutable BEFORE UPDATE OR DELETE ON capture_company_part_confirmation
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();
