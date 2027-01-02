-- What the operator said of a step no round can send: that it was done by hand in InvenTree, or that
-- there is nothing to do. change_key names the step within its round. The latest row of a step is
-- the current one, and one with no answer takes it back. Append-only.
CREATE TABLE manual_hand_record (
  id uuid PRIMARY KEY,
  run_id uuid NOT NULL,
  change_key text NOT NULL CHECK(length(change_key) BETWEEN 1 AND 200),
  sequence bigint NOT NULL CHECK(sequence>0),
  answer text CHECK(answer IN ('done','nothing_to_do')),
  actor_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE(run_id,change_key,sequence),
  FOREIGN KEY(run_id,actor_id) REFERENCES manual_run(id,actor_id)
);
CREATE TRIGGER manual_hand_record_immutable BEFORE UPDATE OR DELETE ON manual_hand_record
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();
