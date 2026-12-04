-- Large blocked validations keep all findings in ordered pages under the same command and lot.
CREATE TABLE manual_match_finding_page (
  prepare_command_id uuid NOT NULL,
  lot_id uuid NOT NULL,
  page integer NOT NULL CHECK (page >= 1),
  findings_bytes bytea NOT NULL CHECK (octet_length(findings_bytes) BETWEEN 1 AND 65536),
  findings_digest bytea NOT NULL CHECK (octet_length(findings_digest) = 32),
  PRIMARY KEY (prepare_command_id, lot_id, page),
  FOREIGN KEY (prepare_command_id, lot_id)
    REFERENCES manual_match_validation(prepare_command_id, lot_id)
);
CREATE TRIGGER manual_match_finding_page_immutable BEFORE UPDATE OR DELETE
  ON manual_match_finding_page FOR EACH ROW EXECUTE FUNCTION reject_authority_change();
