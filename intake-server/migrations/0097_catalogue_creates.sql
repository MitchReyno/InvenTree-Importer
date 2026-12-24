-- A `/5` plan creates the catalogue drafts its Parts use, each as one operation: a category, a
-- parameter template, a template's link to a category, and a manufacturer company.
ALTER TABLE executor_supported_operation DROP CONSTRAINT executor_supported_operation_kind_check;
ALTER TABLE executor_supported_operation ADD CONSTRAINT executor_supported_operation_kind_check CHECK(kind IN ('create_part','parameter','manufacturer','supplier','part_attachment','create_stock','create_location','create_company','part_image','datasheet_fill','parameter_fill','link_stock_barcode','stock_attachment','stock_tags','create_category','create_template','create_category_link','create_manufacturer'));
-- A draft one run of a source creates is used by its key in every later run, never created again.
ALTER TABLE executor_record_identity DROP CONSTRAINT executor_record_identity_kind_check;
ALTER TABLE executor_record_identity ADD CONSTRAINT executor_record_identity_kind_check CHECK(kind IN ('location','company','category','parameter_template','category_parameter','manufacturer'));
-- Preparation journals its list reads for a catalogue draft beside those for a lot; `lot_id` then
-- holds the draft's identity.
ALTER TABLE manual_list_read_intent ADD COLUMN subject_kind text NOT NULL DEFAULT 'lot'
  CHECK(subject_kind IN ('lot','catalogue_draft'));
