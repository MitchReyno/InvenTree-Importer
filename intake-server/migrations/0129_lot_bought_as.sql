-- Which of its Part's supplier parts the operator said a lot on a purchase order was bought as, or
-- that it has no number, with the Part, supplier and numbers it was said for. The latest row of a
-- lot is the current one, and one that names nothing takes it back. Append-only.
CREATE TABLE capture_bought_as (
  id uuid PRIMARY KEY,
  batch_id uuid NOT NULL,
  lot_id uuid NOT NULL,
  part_pk bigint CHECK(part_pk>0),
  part_subject_id uuid,
  supplier_pk bigint CHECK(supplier_pk>0),
  supplier_draft_id uuid,
  numbers text[] NOT NULL CHECK(cardinality(numbers)<=40),
  supplier_part_pk bigint CHECK(supplier_part_pk>0),
  number text CHECK(length(number) BETWEEN 1 AND 256),
  no_number boolean CHECK(no_number),
  revision bigint NOT NULL CHECK(revision>0),
  actor_id uuid NOT NULL REFERENCES operator(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK(num_nonnulls(part_pk,part_subject_id)=1),
  CHECK(num_nonnulls(supplier_pk,supplier_draft_id)=1),
  CHECK(num_nonnulls(supplier_part_pk,number,no_number)<=1),
  UNIQUE(lot_id,revision),
  FOREIGN KEY(batch_id,lot_id) REFERENCES capture_lot(batch_id,id),
  FOREIGN KEY(batch_id,part_subject_id) REFERENCES capture_part(batch_id,id),
  FOREIGN KEY(batch_id,supplier_draft_id) REFERENCES capture_reference_draft_identity(batch_id,draft_id)
);
CREATE TRIGGER capture_bought_as_immutable BEFORE UPDATE OR DELETE ON capture_bought_as
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();
