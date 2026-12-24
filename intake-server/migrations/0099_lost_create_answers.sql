-- The operator's answer for a create that left no record ID, or for an unknown effect whose record
-- differs from what was sent. `name_record` checks the record the operator named, `settle_not_made`
-- settles the create as never made, and `keep_as_found` settles the effect with the record as it is.
-- None of them sends a write.
ALTER TABLE executor_supported_recovery DROP CONSTRAINT executor_supported_recovery_kind_check;
ALTER TABLE executor_supported_recovery ADD CONSTRAINT executor_supported_recovery_kind_check CHECK(kind IN ('resume_effect','verify_effect','resend_link','settle_without_link','resend_tags','name_record','settle_not_made','keep_as_found'));
ALTER TABLE executor_supported_recovery
  ADD COLUMN remote_pk text CHECK(remote_pk ~ '^[1-9][0-9]{0,18}$'),
  -- The stock items the operator was shown and said aren't the one the create made.
  ADD COLUMN ruled_out_pks text[] CHECK(supported_remote_pks_valid(ruled_out_pks) AND cardinality(ruled_out_pks)<=1000),
  ADD CONSTRAINT executor_supported_recovery_answer_check CHECK(
    (remote_pk IS NOT NULL)=(kind IN ('name_record','keep_as_found'))
    AND (ruled_out_pks IS NOT NULL)=(kind='settle_not_made'));
ALTER TABLE executor_supported_conflict DROP CONSTRAINT executor_supported_conflict_reason_check;
ALTER TABLE executor_supported_conflict ADD CONSTRAINT executor_supported_conflict_reason_check CHECK(reason IN ('image_present','datasheet_present','parameter_present','parameter_filled','parameter_missing','attribution_key_taken','attribution_conflict','attribution_key_unlinked','link_not_attributed','attachment_parent_missing','link_item_missing','part_missing','own_record_missing','tags_conflict','existing_value_changed','part_locked','parameter_value_refused','manufacturer_part_present','supplier_part_present','company_role_missing','part_not_purchaseable','create_not_made','record_kept_as_found'));
