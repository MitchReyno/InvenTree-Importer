-- `bench-effects-plan/4` link recovery: the operator may settle a link that can make no other
-- progress, which records `link_not_attributed`; an item carrying the run's own key though no link
-- was sent is `attribution_key_unlinked`; an unknown attachment whose stock item or Part reads as
-- deleted is `attachment_parent_missing`; a link never sent whose item reads as deleted is
-- `link_item_missing`. Each journal intent gets an insert-ordered sequence, so
-- "newer than" between a link, an item read and a read-back never depends on clock time.
-- Earlier rows are numbered in table order; only `/4` reads the sequence, and no `/4` run
-- predates this migration.
ALTER TABLE executor_supported_conflict DROP CONSTRAINT executor_supported_conflict_reason_check;
ALTER TABLE executor_supported_conflict ADD CONSTRAINT executor_supported_conflict_reason_check CHECK(reason IN ('image_present','datasheet_present','parameter_present','parameter_filled','parameter_missing','attribution_key_taken','attribution_conflict','attribution_key_unlinked','link_not_attributed','attachment_parent_missing','link_item_missing'));
ALTER TABLE executor_supported_recovery DROP CONSTRAINT executor_supported_recovery_kind_check;
ALTER TABLE executor_supported_recovery ADD CONSTRAINT executor_supported_recovery_kind_check CHECK(kind IN ('resume_effect','verify_effect','resend_link','settle_without_link'));
ALTER TABLE executor_supported_intent ADD COLUMN sequence bigint GENERATED ALWAYS AS IDENTITY;
