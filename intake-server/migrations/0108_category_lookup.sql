-- A Research session's request to look InvenTree's categories up. The session worker holds no
-- InvenTree credential, so it writes a request here and the web process answers it: a search
-- (`query`), or a read of one category into the batch (`category_pk`). A request leaves `pending`
-- once, to the web process's outcome or to `expired` when the session stops waiting.
-- `batch_id` has no foreign key: the key's share lock on the batch would follow the session's own
-- locks, the opposite order to an operator's edit.
CREATE TABLE agent_category_lookup (
  id uuid PRIMARY KEY,
  attempt_id uuid NOT NULL REFERENCES processing_attempt(id),
  batch_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  target_id uuid NOT NULL,
  target_context_id uuid NOT NULL,
  query text CHECK (char_length(query) BETWEEN 1 AND 100),
  category_pk text CHECK (category_pk ~ '^[1-9][0-9]{0,18}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending','answered','not_found','parent_only','full','unavailable','expired')),
  settled_at timestamptz,
  matches jsonb CHECK (jsonb_array_length(matches) <= 25),
  total integer CHECK (total >= 0),
  observation_id uuid,
  CHECK (num_nonnulls(query,category_pk) = 1),
  CHECK ((state = 'pending') = (settled_at IS NULL)),
  CHECK (num_nonnulls(matches,total) = CASE WHEN state='answered' AND query IS NOT NULL THEN 2 ELSE 0 END),
  CHECK ((observation_id IS NOT NULL) = (state='answered' AND category_pk IS NOT NULL))
);
CREATE INDEX agent_category_lookup_pending ON agent_category_lookup(created_at) WHERE state='pending';
CREATE INDEX agent_category_lookup_attempt ON agent_category_lookup(attempt_id);
CREATE FUNCTION guard_category_lookup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state <> 'pending' THEN
    RAISE EXCEPTION 'category_lookup_settled' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER agent_category_lookup_guard BEFORE UPDATE ON agent_category_lookup
  FOR EACH ROW EXECUTE FUNCTION guard_category_lookup();

-- What a session's InvenTree searches had established about the name of the new category it
-- proposed. Null for any other proposal, and for one published before this was recorded.
ALTER TABLE processing_proposal ADD COLUMN category_check text
  CHECK (category_check IN ('checked','name_exists','unchecked'));
