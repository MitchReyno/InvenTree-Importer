-- Preparation journals what it reads for a new Part's values beside its other reads; `lot_id` then
-- holds the Part's subject.
ALTER TABLE manual_list_read_intent DROP CONSTRAINT manual_list_read_intent_subject_kind_check;
ALTER TABLE manual_list_read_intent ADD CONSTRAINT manual_list_read_intent_subject_kind_check CHECK(subject_kind IN ('lot','catalogue_draft','part','purchase_order'));
