-- What each proposal names: every source it relies on, cites or marks, so that a query can find them
-- without opening the sealed value. Written with the proposal (`proposalLinks` in
-- processing/provenance.ts).
-- Nothing is backfilled: a proposal published earlier would read as resting on nothing, so a
-- database holding one refuses the migration until it is wiped (docs/development.md).
-- Waits for a proposal being published, so the check below sees it.
LOCK TABLE processing_proposal IN SHARE ROW EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM processing_proposal) THEN
    RAISE EXCEPTION 'proposals_without_links: stop the app and run pnpm dev:wipe-batches --write --yes'
      USING ERRCODE='23514';
  END IF;
END $$;

CREATE TABLE processing_proposal_link (
  proposal_id uuid NOT NULL REFERENCES processing_proposal(id) ON DELETE RESTRICT,
  -- `relied`: in `relies_on.sources`. `cited`: in the proposal's or a value's sources. `marked`: an
  -- observation one of Examine's markings reads.
  relation text NOT NULL CHECK (relation IN ('relied','cited','marked')),
  kind text NOT NULL CHECK (kind IN
    ('evidence_observation','media_version','note','inbox_item','proposal','observation_set')),
  -- The id the source names; an observation set is named by its lot.
  source_id uuid NOT NULL,
  version bigint CHECK (version > 0),
  CHECK ((kind='observation_set') = (version IS NOT NULL)),
  UNIQUE NULLS NOT DISTINCT (proposal_id,relation,kind,source_id,version)
);
CREATE INDEX processing_proposal_link_source ON processing_proposal_link(kind,source_id);
CREATE TRIGGER processing_proposal_link_immutable BEFORE UPDATE OR DELETE ON processing_proposal_link
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();
