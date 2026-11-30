-- The operator's confirmation of a key parameter fill on a `/7` lot decided as fill what's missing:
-- the value approval may write into the existing Part's empty parameter, from Research's proposal
-- or typed by the operator. The latest row per lot, Part and template is the current one, and a
-- null value clears it. Append-only; earlier rows stay as history.
CREATE TABLE capture_fill_confirmation (
  id uuid PRIMARY KEY,
  batch_id uuid NOT NULL,
  lot_id uuid NOT NULL,
  part_pk bigint NOT NULL CHECK(part_pk>0),
  template_pk bigint NOT NULL CHECK(template_pk>0),
  value text CHECK(value IS NULL OR length(value) BETWEEN 1 AND 256),
  source_kind text NOT NULL CHECK(source_kind IN ('proposal','operator')),
  source_proposal_id uuid,
  revision bigint NOT NULL CHECK(revision>0),
  actor_id uuid NOT NULL REFERENCES operator(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK((source_kind='proposal') = (source_proposal_id IS NOT NULL)),
  CHECK(value IS NOT NULL OR source_kind='operator'),
  UNIQUE(lot_id,part_pk,template_pk,revision),
  FOREIGN KEY(batch_id,lot_id) REFERENCES capture_lot(batch_id,id)
);
CREATE INDEX capture_fill_confirmation_lot ON capture_fill_confirmation(batch_id,lot_id,part_pk,template_pk,revision DESC);
CREATE TRIGGER capture_fill_confirmation_immutable BEFORE UPDATE OR DELETE ON capture_fill_confirmation
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();
