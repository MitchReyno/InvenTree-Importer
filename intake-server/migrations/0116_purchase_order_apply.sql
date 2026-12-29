-- How a purchase order's steps settle. `resend_receive` and `resend_order_action` send a lost receive,
-- issue or completion once more, after a read showed it had done nothing. `settle_not_received` and
-- `leave_order_as_is` end one that still did nothing, and send nothing.
ALTER TABLE executor_supported_recovery DROP CONSTRAINT executor_supported_recovery_kind_check;
ALTER TABLE executor_supported_recovery ADD CONSTRAINT executor_supported_recovery_kind_check CHECK(kind IN ('resume_effect','verify_effect','resend_link','settle_without_link','resend_tags','name_record','settle_not_made','keep_as_found','resend_receive','settle_not_received','resend_order_action','leave_order_as_is'));
-- What a read found in the way of an order's step, or of stock on it.
ALTER TABLE executor_supported_conflict DROP CONSTRAINT executor_supported_conflict_reason_check;
ALTER TABLE executor_supported_conflict ADD CONSTRAINT executor_supported_conflict_reason_check CHECK(reason IN ('image_present','datasheet_present','parameter_present','parameter_filled','parameter_missing','attribution_key_taken','attribution_conflict','attribution_key_unlinked','link_not_attributed','attachment_parent_missing','link_item_missing','part_missing','own_record_missing','tags_conflict','existing_value_changed','part_locked','parameter_value_refused','manufacturer_part_present','supplier_part_present','company_role_missing','part_not_purchaseable','create_not_made','record_kept_as_found','earlier_stock_found','order_not_unique','order_differs','order_status_changed','order_line_differs','order_line_received','order_settings_changed','order_left_as_is','part_virtual'));
-- An order gets a provenance file from each round that wrote to it.
ALTER TABLE executor_record_file DROP CONSTRAINT executor_record_file_record_model_check;
ALTER TABLE executor_record_file ADD CONSTRAINT executor_record_file_record_model_check CHECK(record_model IN ('part','manufacturerpart','supplierpart','stockitem','company','purchaseorder'));
