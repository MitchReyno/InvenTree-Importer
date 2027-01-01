-- Why the decoder made no page extract. Every other result has none, as earlier rows do.
ALTER TABLE media_decode_result
  ADD COLUMN reason text CHECK(reason IN ('page_range_out_of_bounds','pdf_encrypted','pdf_malformed','pdf_too_many_pages','extract_too_large')),
  ADD CONSTRAINT media_decode_result_reason_state_check CHECK(reason IS NULL OR state<>'ready');
-- Where a file the server fetched came from, and when. An upload has neither.
ALTER TABLE media_evidence
  ADD COLUMN source_url text CHECK(length(source_url) BETWEEN 1 AND 2048),
  ADD COLUMN fetched_at timestamptz,
  ADD CONSTRAINT media_evidence_source_check CHECK((source_url IS NULL) = (fetched_at IS NULL));
-- A `/5` plan attaches a datasheet to a manufacturer part.
ALTER TABLE executor_supported_operation DROP CONSTRAINT executor_supported_operation_kind_check;
ALTER TABLE executor_supported_operation ADD CONSTRAINT executor_supported_operation_kind_check CHECK(kind IN ('create_part','parameter','manufacturer','supplier','part_attachment','create_stock','create_location','create_company','part_image','datasheet_fill','parameter_fill','link_stock_barcode','stock_attachment','stock_tags','create_category','create_template','create_category_link','create_manufacturer','parameter_change','add_manufacturer_part','add_supplier_part','manufacturer_datasheet'));
