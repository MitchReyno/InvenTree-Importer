-- An output a session kept from an earlier one for its lot's identity now. `patch_bytes` is what it
-- changed, as canonical JSON; an empty list keeps the output whole.
CREATE TABLE processing_proposal_kept (
  proposal_id uuid PRIMARY KEY REFERENCES processing_proposal(id) ON DELETE RESTRICT,
  kept_from uuid NOT NULL REFERENCES processing_proposal(id) ON DELETE RESTRICT,
  lot_id uuid NOT NULL,
  patch_bytes bytea NOT NULL,
  patch_digest bytea NOT NULL CHECK(patch_digest = sha256(patch_bytes)),
  CHECK(kept_from <> proposal_id)
);
CREATE INDEX processing_proposal_kept_from ON processing_proposal_kept(kept_from);
CREATE TRIGGER processing_proposal_kept_immutable BEFORE UPDATE OR DELETE ON processing_proposal_kept
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();
