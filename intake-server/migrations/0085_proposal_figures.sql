-- Each field-question figure an Examine record gives, in the agent's order per field, with the
-- view recipe it shows. The render sweep keeps a view while a stored figure shows it.
CREATE TABLE processing_proposal_figure (
  proposal_id uuid NOT NULL REFERENCES processing_proposal(id) ON DELETE RESTRICT,
  field text NOT NULL
    CHECK(field IN ('mpn','manufacturer','quantity','packaging','date_code','condition')),
  figure_index smallint NOT NULL CHECK(figure_index BETWEEN 1 AND 5),
  batch_id uuid NOT NULL,
  version_id uuid NOT NULL,
  page integer NOT NULL CHECK(page BETWEEN 1 AND 30),
  recipe_digest bytea NOT NULL CHECK(octet_length(recipe_digest)=32),
  PRIMARY KEY(proposal_id,field,figure_index),
  FOREIGN KEY(batch_id,version_id) REFERENCES media_version(batch_id,id) ON DELETE RESTRICT
);
CREATE INDEX processing_proposal_figure_recipe ON processing_proposal_figure(recipe_digest);
CREATE INDEX processing_proposal_figure_batch ON processing_proposal_figure(batch_id);
CREATE TRIGGER processing_proposal_figure_immutable BEFORE UPDATE OR DELETE ON processing_proposal_figure
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();
