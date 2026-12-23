-- An identity rests on what its lot's observations read and where, not on how many items they
-- show. `members` keeps each member's id and a digest of its readings and region, and `cited` the
-- same for each observation the identity cites. Rows of the earlier shape have no `cited`: remove
-- the batches holding them first.
ALTER TABLE processing_identity_basis
  ADD COLUMN cited jsonb NOT NULL CHECK (jsonb_typeof(cited)='array');
