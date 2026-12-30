-- The photos and documents a round's archive holds, and those left out to fit InvenTree's upload
-- limit. The plan holds its digest.
CREATE TABLE manual_preparation_archive (
  preparation_id uuid PRIMARY KEY REFERENCES manual_preparation(id),
  list_bytes bytea NOT NULL CHECK(octet_length(list_bytes) BETWEEN 2 AND 262144),
  list_digest bytea NOT NULL CHECK(octet_length(list_digest)=32),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER manual_preparation_archive_immutable BEFORE UPDATE OR DELETE ON manual_preparation_archive
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();
-- A round sends its order one zip of the batch's evidence beside its provenance file. An archive's
-- `outcomes_digest` is its list's digest. Its bytes are built again for each send, so none are kept.
ALTER TABLE executor_record_file ADD COLUMN purpose text NOT NULL DEFAULT 'provenance' CHECK(purpose IN ('provenance','archive'));
ALTER TABLE executor_record_file ALTER COLUMN purpose DROP DEFAULT;
ALTER TABLE executor_record_file ALTER COLUMN file_bytes DROP NOT NULL;
ALTER TABLE executor_record_file DROP CONSTRAINT executor_record_file_name_check;
ALTER TABLE executor_record_file ADD CONSTRAINT executor_record_file_purpose_shape CHECK(
  CASE purpose
    WHEN 'provenance' THEN file_bytes IS NOT NULL AND name ~ '^provenance-[0-9a-f]{8}-[0-9a-f]{12}[.]json$'
    ELSE file_bytes IS NULL AND follows_id IS NULL AND record_model='purchaseorder' AND name ~ '^evidence-[0-9a-f]{12}[.]zip$'
  END
);
-- Each round asks whether an archive with its list is confirmed on its order.
CREATE INDEX executor_record_file_archive ON executor_record_file(record_pk) WHERE purpose='archive';
