-- The identity revision of the lot a question is about when it was asked; none for a question about
-- no lot, or one asked before the lot had an identity.
ALTER TABLE processing_question ADD COLUMN identity_revision bigint CHECK(identity_revision >= 1);

-- A session closing its own question: the question's state becomes `superseded`, and this says why.
CREATE TABLE processing_question_closure (
  question_id uuid PRIMARY KEY REFERENCES processing_question(id) ON DELETE RESTRICT,
  reason text NOT NULL CHECK(reason IN ('answered_by_change','invalid','redundant')),
  note text CHECK(length(note) BETWEEN 1 AND 500),
  attempt_id uuid NOT NULL REFERENCES processing_attempt(id) ON DELETE RESTRICT,
  -- The lot's identity revision when the question closed.
  identity_revision bigint CHECK(identity_revision >= 1),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER processing_question_closure_immutable BEFORE UPDATE OR DELETE ON processing_question_closure
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();
