-- Match's validation before approval (pass 3). Preparation reruns Match's search for each
-- selected lot of a `/7` batch as preparation target reads: a versioned list-read intent is
-- committed before each read and its result retained after, beside the model and PK journal of
-- 0004. The validation itself is recorded per lot with the search generation, identity revision,
-- outcome revision and key digest it was built from, which approval checks under the lot's Match
-- lock. Earlier pipelines write none of these.

CREATE TABLE manual_list_read_intent (
  id uuid PRIMARY KEY,
  batch_id uuid NOT NULL,
  prepare_command_id uuid NOT NULL,
  lot_id uuid NOT NULL,
  -- The read's order within the lot's validation.
  sequence integer NOT NULL CHECK (sequence BETWEEN 1 AND 100000),
  -- `bench-preparation-list-read/1`: the read kind, its named filters and its page.
  intent_bytes bytea NOT NULL CHECK (octet_length(intent_bytes) BETWEEN 1 AND 4096),
  intent_digest bytea NOT NULL CHECK (octet_length(intent_digest) = 32),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (batch_id, prepare_command_id) REFERENCES manual_prepare_command(batch_id, id),
  UNIQUE (prepare_command_id, lot_id, sequence)
);
CREATE TABLE manual_list_read_result (
  intent_id uuid PRIMARY KEY REFERENCES manual_list_read_intent(id),
  outcome text NOT NULL CHECK (outcome IN ('found', 'empty', 'unavailable')),
  receipt_bytes bytea NOT NULL CHECK (octet_length(receipt_bytes) BETWEEN 1 AND 16384),
  receipt_digest bytea NOT NULL CHECK (octet_length(receipt_digest) = 32),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- One lot's validation within one preparation command. `search` reran Match's search;
-- `no_searchable_key` checked only the retained contribution history, for a lot decided as new
-- Part with no strong key. The contribution-history check is a local result, kept here rather
-- than in the read journal.
CREATE TABLE manual_match_validation (
  prepare_command_id uuid NOT NULL,
  batch_id uuid NOT NULL,
  lot_id uuid NOT NULL REFERENCES processing_match(lot_id),
  kind text NOT NULL CHECK (kind IN ('search', 'no_searchable_key')),
  result text NOT NULL CHECK (result IN ('passed', 'blocked', 'unavailable')),
  search_generation bigint NOT NULL CHECK (search_generation >= 1),
  identity_revision bigint NOT NULL CHECK (identity_revision >= 1),
  outcome_revision bigint NOT NULL CHECK (outcome_revision >= 1),
  keys_digest bytea NOT NULL CHECK (octet_length(keys_digest) = 32),
  local_bytes bytea NOT NULL CHECK (octet_length(local_bytes) BETWEEN 1 AND 8192),
  local_digest bytea NOT NULL CHECK (octet_length(local_digest) = 32),
  findings_bytes bytea NOT NULL CHECK (octet_length(findings_bytes) BETWEEN 1 AND 65536),
  findings_digest bytea NOT NULL CHECK (octet_length(findings_digest) = 32),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (prepare_command_id, lot_id),
  FOREIGN KEY (batch_id, prepare_command_id) REFERENCES manual_prepare_command(batch_id, id)
);

DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['manual_list_read_intent','manual_list_read_result','manual_match_validation'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION reject_authority_change()',name||'_immutable',name);
  END LOOP;
END $$;
