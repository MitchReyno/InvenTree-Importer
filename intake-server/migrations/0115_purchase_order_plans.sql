-- A `/5` plan can hold one purchase order: its create and note, a line for each lot, its issue and
-- its completion, each one operation.
ALTER TABLE executor_supported_operation DROP CONSTRAINT executor_supported_operation_kind_check;
ALTER TABLE executor_supported_operation ADD CONSTRAINT executor_supported_operation_kind_check CHECK(kind IN ('create_part','parameter','manufacturer','supplier','part_attachment','create_stock','create_location','create_company','part_image','datasheet_fill','parameter_fill','link_stock_barcode','stock_attachment','stock_tags','stock_note','create_category','create_template','create_category_link','create_manufacturer','parameter_change','add_manufacturer_part','add_supplier_part','manufacturer_datasheet','create_order','order_note','create_order_line','issue_order','complete_order'));
-- The order one run of a source makes is the one every later round adds to.
ALTER TABLE executor_record_identity DROP CONSTRAINT executor_record_identity_kind_check;
ALTER TABLE executor_record_identity ADD CONSTRAINT executor_record_identity_kind_check CHECK(kind IN ('location','company','category','parameter_template','category_parameter','manufacturer','purchase_order'));
-- Preparation journals what it reads for an order beside its other reads; `lot_id` then holds the
-- batch.
ALTER TABLE manual_list_read_intent DROP CONSTRAINT manual_list_read_intent_subject_kind_check;
ALTER TABLE manual_list_read_intent ADD CONSTRAINT manual_list_read_intent_subject_kind_check CHECK(subject_kind IN ('lot','catalogue_draft','purchase_order'));
-- What those reads found, from which approval plans the same order again without reading.
CREATE TABLE manual_order_reading (
  prepare_command_id uuid PRIMARY KEY REFERENCES manual_prepare_command(id),
  reading_bytes bytea NOT NULL CHECK(octet_length(reading_bytes) BETWEEN 2 AND 1048576),
  reading_digest bytea NOT NULL CHECK(octet_length(reading_digest)=32),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER manual_order_reading_immutable BEFORE UPDATE OR DELETE ON manual_order_reading FOR EACH ROW EXECUTE FUNCTION reject_authority_change();
