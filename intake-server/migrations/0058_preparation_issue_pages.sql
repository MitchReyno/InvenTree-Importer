-- Bounded immutable pages for blocked preparations, including refusals before a command starts.
CREATE TABLE manual_preparation_issue_page (
  id uuid PRIMARY KEY,
  batch_id uuid NOT NULL REFERENCES capture_batch(id),
  page_bytes bytea NOT NULL CHECK (octet_length(page_bytes) BETWEEN 1 AND 131072),
  page_digest bytea NOT NULL CHECK (octet_length(page_digest) = 32)
);
CREATE TRIGGER manual_preparation_issue_page_immutable BEFORE UPDATE OR DELETE
  ON manual_preparation_issue_page FOR EACH ROW EXECUTE FUNCTION reject_authority_change();
