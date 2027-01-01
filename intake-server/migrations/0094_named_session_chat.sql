-- A chat message names the session it was sent to, so only that session, or the replacement an
-- operator's Start fresh makes for it, is given the message. Nothing is backfilled: earlier rows
-- name no session and still wait on their lot for whichever session holds it.
ALTER TABLE agent_session_inbox
  ADD COLUMN expected_attempt_id uuid REFERENCES processing_attempt(id) ON DELETE RESTRICT,
  ADD CONSTRAINT agent_session_inbox_expected_attempt_check
    CHECK (expected_attempt_id IS NULL OR (kind = 'chat' AND actor_id IS NOT NULL));

-- Which session acknowledged each interval. A lot's later session can pass an item it was never
-- given, so the cursor alone doesn't say the named session read it.
ALTER TABLE agent_session_ack
  ADD COLUMN attempt_id uuid REFERENCES processing_attempt(id) ON DELETE RESTRICT;

-- Unread named messages Start fresh moved from the session it replaced. The replacement of a `/7`
-- lot exists only once a group claims the lot's queue entry, so that claim fills `to_attempt_id`.
CREATE TABLE agent_session_inbox_handover (
  item_id uuid NOT NULL REFERENCES agent_session_inbox(id) ON DELETE RESTRICT,
  from_attempt_id uuid NOT NULL REFERENCES processing_attempt(id) ON DELETE RESTRICT,
  to_attempt_id uuid REFERENCES processing_attempt(id) ON DELETE RESTRICT,
  -- The queue entry Start fresh made for the lot; null when it made the attempt itself.
  queue_generation bigint CHECK (queue_generation > 0),
  handed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (item_id, from_attempt_id),
  CHECK (from_attempt_id <> to_attempt_id),
  CHECK (to_attempt_id IS NOT NULL OR queue_generation IS NOT NULL)
);
CREATE UNIQUE INDEX agent_session_inbox_handover_to
  ON agent_session_inbox_handover(item_id, to_attempt_id);

-- Until its replacement exists a row may name it, or follow the lot to its newer queue entry.
-- Nothing else about it changes.
CREATE FUNCTION settle_inbox_handover_once() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.to_attempt_id IS NOT NULL
     OR (NEW.item_id, NEW.from_attempt_id, NEW.handed_at)
        IS DISTINCT FROM (OLD.item_id, OLD.from_attempt_id, OLD.handed_at)
     OR NEW.queue_generation IS NULL OR NEW.queue_generation < OLD.queue_generation THEN
    RAISE EXCEPTION 'inbox handover is settled' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER agent_session_inbox_handover_settled
  BEFORE UPDATE OR DELETE ON agent_session_inbox_handover
  FOR EACH ROW EXECUTE FUNCTION settle_inbox_handover_once();

-- Whether an inbox item may go to session `reader`: it names no session, or `reader` is the one it
-- names or was moved to and Start fresh hasn't moved it on. Every reader of pending items asks it.
CREATE FUNCTION inbox_item_reads(item uuid, expected uuid, reader uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT expected IS NULL OR (
    (expected = reader OR EXISTS (
      SELECT 1 FROM public.agent_session_inbox_handover h
       WHERE h.item_id = item AND h.to_attempt_id = reader))
    AND NOT EXISTS (
      SELECT 1 FROM public.agent_session_inbox_handover h
       WHERE h.item_id = item AND h.from_attempt_id = reader))
$$;
