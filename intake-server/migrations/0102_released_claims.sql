-- A run claims each lot, new Part, new record and upload it was approved for. What a settled run
-- never made may be claimed again by a later run, so each key now includes the run.
-- `replaces_run_id` names the run whose claim this one follows. A key has one first claim, and each
-- claim is followed at most once, so two approvals racing for one released claim can't both commit.
-- Whether a claim is still live is worked out from its run's journal (`claims.service.ts`).
ALTER TABLE executor_operation
  DROP CONSTRAINT executor_operation_target_id_original_key_contribution_key_key,
  DROP CONSTRAINT executor_operation_target_id_contribution_key_key,
  ADD COLUMN replaces_run_id uuid CHECK(replaces_run_id<>run_id),
  ADD CONSTRAINT executor_operation_claim_key UNIQUE(target_id,contribution_key,run_id),
  ADD CONSTRAINT executor_operation_replaces_key
    UNIQUE NULLS NOT DISTINCT(target_id,contribution_key,replaces_run_id);
ALTER TABLE executor_operation
  ADD CONSTRAINT executor_operation_replaces_fkey FOREIGN KEY(target_id,contribution_key,replaces_run_id)
    REFERENCES executor_operation(target_id,contribution_key,run_id);

ALTER TABLE executor_part_identity
  DROP CONSTRAINT executor_part_identity_pkey,
  ADD COLUMN replaces_run_id uuid CHECK(replaces_run_id<>run_id),
  ADD PRIMARY KEY(target_id,original_key,part_subject_id,run_id),
  ADD CONSTRAINT executor_part_identity_replaces_key
    UNIQUE NULLS NOT DISTINCT(target_id,original_key,part_subject_id,replaces_run_id);
ALTER TABLE executor_part_identity
  ADD CONSTRAINT executor_part_identity_replaces_fkey
    FOREIGN KEY(target_id,original_key,part_subject_id,replaces_run_id)
    REFERENCES executor_part_identity(target_id,original_key,part_subject_id,run_id);

ALTER TABLE executor_record_identity
  DROP CONSTRAINT executor_record_identity_pkey,
  ADD COLUMN replaces_run_id uuid CHECK(replaces_run_id<>run_id),
  ADD PRIMARY KEY(target_id,original_key,draft_id,run_id),
  ADD CONSTRAINT executor_record_identity_replaces_key
    UNIQUE NULLS NOT DISTINCT(target_id,original_key,draft_id,replaces_run_id);
ALTER TABLE executor_record_identity
  ADD CONSTRAINT executor_record_identity_replaces_fkey
    FOREIGN KEY(target_id,original_key,draft_id,replaces_run_id)
    REFERENCES executor_record_identity(target_id,original_key,draft_id,run_id);

ALTER TABLE executor_part_transfer
  DROP CONSTRAINT executor_part_transfer_pkey,
  ADD COLUMN replaces_run_id uuid CHECK(replaces_run_id<>run_id),
  ADD PRIMARY KEY(target_id,original_key,part_subject_id,destination_key,version_id,blob_digest,run_id),
  ADD CONSTRAINT executor_part_transfer_replaces_key UNIQUE NULLS NOT DISTINCT(
    target_id,original_key,part_subject_id,destination_key,version_id,blob_digest,replaces_run_id);
ALTER TABLE executor_part_transfer
  ADD CONSTRAINT executor_part_transfer_replaces_fkey FOREIGN KEY(
    target_id,original_key,part_subject_id,destination_key,version_id,blob_digest,replaces_run_id)
    REFERENCES executor_part_transfer(
      target_id,original_key,part_subject_id,destination_key,version_id,blob_digest,run_id);

-- `earlier_stock_found`: an item InvenTree has may be the one an earlier run of the lot made, after
-- the operator said that run made nothing, so the line isn't sent.
ALTER TABLE executor_supported_conflict DROP CONSTRAINT executor_supported_conflict_reason_check;
ALTER TABLE executor_supported_conflict ADD CONSTRAINT executor_supported_conflict_reason_check CHECK(reason IN ('image_present','datasheet_present','parameter_present','parameter_filled','parameter_missing','attribution_key_taken','attribution_conflict','attribution_key_unlinked','link_not_attributed','attachment_parent_missing','link_item_missing','part_missing','own_record_missing','tags_conflict','existing_value_changed','part_locked','parameter_value_refused','manufacturer_part_present','supplier_part_present','company_role_missing','part_not_purchaseable','create_not_made','record_kept_as_found','earlier_stock_found'));
