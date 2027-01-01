-- `bench-effects-plan/4`: each stock line's barcode link and its stock attachments are supported
-- operations; a key owned before the create, or another barcode on the item, is a recorded
-- conflict; a link sent but unconfirmed may be resent once under its original run.
ALTER TABLE executor_supported_operation DROP CONSTRAINT executor_supported_operation_kind_check;
ALTER TABLE executor_supported_operation ADD CONSTRAINT executor_supported_operation_kind_check CHECK(kind IN ('create_part','parameter','manufacturer','supplier','part_attachment','create_stock','create_location','create_company','part_image','datasheet_fill','parameter_fill','link_stock_barcode','stock_attachment'));
ALTER TABLE executor_supported_conflict DROP CONSTRAINT executor_supported_conflict_reason_check;
ALTER TABLE executor_supported_conflict ADD CONSTRAINT executor_supported_conflict_reason_check CHECK(reason IN ('image_present','datasheet_present','parameter_present','parameter_filled','parameter_missing','attribution_key_taken','attribution_conflict'));
ALTER TABLE executor_supported_recovery DROP CONSTRAINT executor_supported_recovery_kind_check;
ALTER TABLE executor_supported_recovery ADD CONSTRAINT executor_supported_recovery_kind_check CHECK(kind IN ('resume_effect','verify_effect','resend_link'));
