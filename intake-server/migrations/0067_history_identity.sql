-- The database history's identity. A restore writes a new one, so a browser that sees it change
-- knows its state, revisions and drafts came from another history. Exactly one row.
CREATE TABLE history_identity (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  id uuid NOT NULL
);
INSERT INTO history_identity (id) VALUES (gen_random_uuid());
