-- Identify mode and identity amendments: a lot with Examine evidence and no strong key is
-- identified by Research before Match searches it, Research's amendments are merged into the
-- lot's identity by the session worker's writer loop, and a session's mode can change through a
-- `match` change it acknowledges. Earlier pipelines write none of these.

-- A lot Research is identifying; its identity's revision advances whenever Examine's identity,
-- the operator's identifiers or an applied amendment change it, and never for a repeat search.
ALTER TABLE processing_match DROP CONSTRAINT processing_match_state_check;
ALTER TABLE processing_match ADD CONSTRAINT processing_match_state_check
  CHECK (state IN ('searching','unavailable','clear','question','decided','held','identifying'));
ALTER TABLE processing_match
  ADD COLUMN identity_revision bigint NOT NULL DEFAULT 1 CHECK (identity_revision >= 1);

-- Outcome pinning: each search request records a digest of the keys its identity core gives
-- (its match notes' keys left out), and each outcome the identity revision and key digest it was
-- decided for. An outcome is in force only while both are the lot's; otherwise the lot waits for
-- a fresh search. Outcomes recorded before this migration have neither, so they are never in force.
ALTER TABLE processing_match_search
  ADD COLUMN keys_digest bytea CHECK (keys_digest IS NULL OR octet_length(keys_digest) = 32);
ALTER TABLE processing_match_outcome
  ADD COLUMN identity_revision bigint CHECK (identity_revision IS NULL OR identity_revision >= 1),
  ADD COLUMN keys_digest bytea CHECK (keys_digest IS NULL OR octet_length(keys_digest) = 32);

-- An amendment that names a different part asks the operator rather than replacing the identity.
-- An amendment's question keeps the Capture binding it was asked under; another binding makes it
-- unanswerable and lets a search replace it.
ALTER TABLE processing_match_question ADD COLUMN binding jsonb;
ALTER TABLE processing_match_question DROP CONSTRAINT processing_match_question_kind_check;
ALTER TABLE processing_match_question ADD CONSTRAINT processing_match_question_kind_check
  CHECK (kind IN ('candidates','contribution','unresolved','target_lost','conflict'));

-- Research's identity work for a lot, recorded with the proposal under the lot's Match lock: an
-- amendment, or a full-mode proposal whose match notes add keys. The session worker's writer loop
-- applies it in its own transaction; until then the lot's stages wait.
CREATE TABLE processing_identity_work (
  proposal_id uuid PRIMARY KEY REFERENCES processing_proposal(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('amendment','note')),
  lot_id uuid NOT NULL REFERENCES processing_match(lot_id) ON DELETE RESTRICT,
  batch_id uuid NOT NULL REFERENCES capture_batch(id) ON DELETE RESTRICT,
  lineage_id uuid NOT NULL REFERENCES processing_job(id) ON DELETE RESTRICT,
  attempt_id uuid NOT NULL REFERENCES processing_attempt(id) ON DELETE RESTRICT,
  -- The lot's identity revision and Capture binding the work was published against.
  base_revision bigint NOT NULL CHECK (base_revision >= 1),
  binding jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX processing_identity_work_lot ON processing_identity_work(lot_id, recorded_at);
CREATE TRIGGER processing_identity_work_immutable BEFORE UPDATE OR DELETE ON processing_identity_work
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();

-- How the writer loop settled each piece of work; work without a row is pending.
CREATE TABLE processing_identity_work_settlement (
  proposal_id uuid PRIMARY KEY REFERENCES processing_identity_work(proposal_id) ON DELETE RESTRICT,
  outcome text NOT NULL CHECK (outcome IN ('merged','question','superseded','ignored')),
  -- The identity revision the lot had once the work settled.
  identity_revision bigint NOT NULL CHECK (identity_revision >= 1),
  -- A label the amendment proposes for a lot the operator edited, which it can only suggest.
  label_suggestion text CHECK (label_suggestion IS NULL OR length(label_suggestion) BETWEEN 1 AND 256),
  -- The question an unresolved or replacing amendment opened, which rests on that amendment.
  question_id uuid REFERENCES processing_match_question(id) ON DELETE RESTRICT,
  settled_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER processing_identity_work_settlement_immutable BEFORE UPDATE OR DELETE
  ON processing_identity_work_settlement
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();

-- Each `match` change a session acknowledged: the mode it applied to the attempt, or none when it
-- was no longer current (`applied` false). The latest applied row is the attempt's mode.
CREATE TABLE processing_attempt_mode (
  inbox_item_id uuid PRIMARY KEY REFERENCES agent_session_inbox(id) ON DELETE RESTRICT,
  attempt_id uuid NOT NULL REFERENCES processing_attempt(id) ON DELETE RESTRICT,
  lot_id uuid NOT NULL,
  outcome_revision bigint NOT NULL CHECK (outcome_revision >= 1),
  generation bigint NOT NULL CHECK (generation >= 1),
  identity_revision bigint NOT NULL CHECK (identity_revision >= 1),
  mode jsonb NOT NULL,
  -- The lot's Capture binding the mode applies under: Match's own decision may give a lot with
  -- no Part a draft of its own without making the session start again.
  binding jsonb,
  applied boolean NOT NULL,
  -- Set once the session has had a turn in the mode, so a continuation is dispatched once.
  continued boolean NOT NULL DEFAULT false,
  acknowledged_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX processing_attempt_mode_attempt ON processing_attempt_mode(attempt_id, acknowledged_at);

-- What a `/7` research/1 or images/1 was published under: the lot's Match outcome revision,
-- identity revision and Capture binding then. Reads show it stale once any has moved on.
CREATE TABLE processing_proposal_match (
  proposal_id uuid PRIMARY KEY REFERENCES processing_proposal(id) ON DELETE RESTRICT,
  lot_id uuid NOT NULL,
  outcome_revision bigint NOT NULL CHECK (outcome_revision >= 1),
  identity_revision bigint NOT NULL CHECK (identity_revision >= 1),
  -- The lot's Capture binding then; another binding since makes the output stale too.
  binding jsonb NOT NULL
);
CREATE TRIGGER processing_proposal_match_immutable BEFORE UPDATE OR DELETE ON processing_proposal_match
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();
