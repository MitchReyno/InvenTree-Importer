-- Multi-lot Research and Images sessions. An attempt binds 1 to N lot jobs through its
-- memberships; a `/7` lot job waits unclaimed, with no attempt, until a claim groups it. Every
-- earlier attempt keeps one membership, for its own job, so legacy rows are unchanged in meaning.

-- A session lineage: a job's own (every earlier lineage, and each lot's items) or a lot group's.
CREATE TABLE agent_session_lineage (
  id uuid PRIMARY KEY,
  batch_id uuid NOT NULL REFERENCES capture_batch(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('job','group')),
  -- A group serves one stage; a job's lineage takes its stage from the job.
  stage text CHECK (stage IS NULL OR stage IN ('research','images')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind='group') = (stage IS NOT NULL))
);
INSERT INTO agent_session_lineage(id,batch_id,kind) SELECT id,batch_id,'job' FROM processing_job;
CREATE FUNCTION add_job_lineage() RETURNS trigger LANGUAGE plpgsql
  SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  INSERT INTO public.agent_session_lineage(id,batch_id,kind) VALUES(NEW.id,NEW.batch_id,'job');
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION add_job_lineage() FROM PUBLIC;
CREATE TRIGGER processing_job_lineage AFTER INSERT ON processing_job
  FOR EACH ROW EXECUTE FUNCTION add_job_lineage();
CREATE TRIGGER agent_session_lineage_immutable BEFORE UPDATE OR DELETE ON agent_session_lineage
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();

ALTER TABLE agent_session DROP CONSTRAINT agent_session_session_lineage_id_fkey,
  ADD CONSTRAINT agent_session_session_lineage_id_fkey FOREIGN KEY (session_lineage_id)
    REFERENCES agent_session_lineage(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE agent_session_inbox DROP CONSTRAINT agent_session_inbox_session_lineage_id_fkey,
  ADD CONSTRAINT agent_session_inbox_session_lineage_id_fkey FOREIGN KEY (session_lineage_id)
    REFERENCES agent_session_lineage(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE agent_session_cursor DROP CONSTRAINT agent_session_cursor_session_lineage_id_fkey,
  ADD CONSTRAINT agent_session_cursor_session_lineage_id_fkey FOREIGN KEY (session_lineage_id)
    REFERENCES agent_session_lineage(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

-- Membership: which lot jobs an attempt holds, and how each one's part in it ended.
CREATE TABLE processing_attempt_lot (
  -- Deferred: an attempt is inserted before a new job, as the job's own foreign key allows.
  attempt_id uuid NOT NULL REFERENCES processing_attempt(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  job_id uuid NOT NULL REFERENCES processing_job(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  -- The lot's own sealed input: the attempt's for its anchor, each other member's its own.
  input_id uuid NOT NULL REFERENCES processing_input(id) ON DELETE RESTRICT,
  state text NOT NULL DEFAULT 'active'
    CHECK (state IN ('active','released','finished','cancelled','failed')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  PRIMARY KEY (attempt_id,job_id),
  UNIQUE (job_id,attempt_id),
  UNIQUE (attempt_id,input_id),
  UNIQUE (attempt_id,job_id,input_id),
  CHECK ((state='active') = (ended_at IS NULL))
);
CREATE INDEX processing_attempt_lot_active ON processing_attempt_lot(attempt_id) WHERE state='active';
INSERT INTO processing_attempt_lot(attempt_id,job_id,input_id,joined_at)
  SELECT a.id,a.job_id,a.input_id,now() FROM processing_attempt a;
CREATE FUNCTION add_attempt_membership() RETURNS trigger LANGUAGE plpgsql
  SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  INSERT INTO public.processing_attempt_lot(attempt_id,job_id,input_id) VALUES(NEW.id,NEW.job_id,NEW.input_id);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION add_attempt_membership() FROM PUBLIC;
CREATE TRIGGER processing_attempt_membership AFTER INSERT ON processing_attempt
  FOR EACH ROW EXECUTE FUNCTION add_attempt_membership();
-- A membership's identity never changes; only its state moves on, once, from active.
CREATE FUNCTION guard_attempt_membership() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' OR NEW.attempt_id<>OLD.attempt_id OR NEW.job_id<>OLD.job_id
    OR NEW.input_id<>OLD.input_id OR NEW.joined_at<>OLD.joined_at OR OLD.state<>'active' THEN
    RAISE EXCEPTION 'attempt_membership_immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER processing_attempt_lot_guard BEFORE UPDATE OR DELETE ON processing_attempt_lot
  FOR EACH ROW EXECUTE FUNCTION guard_attempt_membership();

-- A group's attempt: its lineage, and the cap it was sealed with.
CREATE TABLE processing_lot_group (
  attempt_id uuid PRIMARY KEY REFERENCES processing_attempt(id) ON DELETE RESTRICT,
  lineage_id uuid NOT NULL UNIQUE REFERENCES agent_session_lineage(id) ON DELETE RESTRICT,
  stage text NOT NULL CHECK (stage IN ('research','images')),
  lots_per_session smallint NOT NULL CHECK (lots_per_session BETWEEN 1 AND 20)
);
CREATE TRIGGER processing_lot_group_immutable BEFORE UPDATE OR DELETE ON processing_lot_group
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();

-- A lot job waits unclaimed, with no attempt, from queueing until a claim groups it.
ALTER TABLE processing_job DROP CONSTRAINT processing_current_attempt_fk,
  DROP CONSTRAINT processing_job_state_check,
  ALTER COLUMN current_attempt_id DROP NOT NULL,
  ADD COLUMN unclaimed_since timestamptz,
  ADD CONSTRAINT processing_job_state_check CHECK (state IN ('unclaimed','queued','running',
    'waiting_for_user','waiting_for_login','waiting_for_capacity','ready','failed','cancelled',
    'superseded','interrupted')),
  ADD CONSTRAINT processing_job_unclaimed_check CHECK (
    (state='unclaimed') = (unclaimed_since IS NOT NULL AND current_attempt_id IS NULL)
    AND (current_attempt_id IS NOT NULL OR state IN ('unclaimed','superseded','cancelled','failed'))),
  ADD CONSTRAINT processing_current_attempt_fk FOREIGN KEY (id,current_attempt_id)
    REFERENCES processing_attempt_lot(job_id,attempt_id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX processing_job_unclaimed ON processing_job(batch_id,stage,unclaimed_since)
  WHERE state='unclaimed';

-- A lot's questions and answers name its membership, so any member's are kept, anchor or not.
-- One foreign key over all three, so a question's job and input are the same lot's.
ALTER TABLE processing_question DROP CONSTRAINT processing_question_job_id_attempt_id_fkey,
  DROP CONSTRAINT processing_question_attempt_id_input_id_fkey,
  ADD CONSTRAINT processing_question_membership_fkey FOREIGN KEY (attempt_id,job_id,input_id)
    REFERENCES processing_attempt_lot(attempt_id,job_id,input_id) ON DELETE RESTRICT;
ALTER TABLE processing_answer DROP CONSTRAINT processing_answer_job_id_continuation_attempt_id_fkey,
  ADD CONSTRAINT processing_answer_job_id_continuation_attempt_id_fkey FOREIGN KEY (job_id,continuation_attempt_id)
    REFERENCES processing_attempt_lot(job_id,attempt_id) ON DELETE RESTRICT;

-- Lots per session, sealed into each new `/7` Research and Images group.
ALTER TABLE agent_settings
  ADD COLUMN research_lots_per_session smallint NOT NULL DEFAULT 5
    CHECK (research_lots_per_session BETWEEN 1 AND 20),
  ADD COLUMN images_lots_per_session smallint NOT NULL DEFAULT 8
    CHECK (images_lots_per_session BETWEEN 1 AND 20);

-- The lot job a proposal is about: in a lot group, the member whose lot it names; otherwise its
-- attempt's own job. Readers that tell a proposal's session about it use this lot's lineage.
CREATE FUNCTION processing_proposal_job(proposal uuid) RETURNS uuid LANGUAGE sql STABLE
  SET search_path=pg_catalog AS $$
  SELECT COALESCE(
    (SELECT m.job_id FROM public.processing_proposal p
       JOIN public.processing_lot_group g ON g.attempt_id=p.attempt_id
       JOIN public.processing_attempt_lot m ON m.attempt_id=p.attempt_id
       JOIN public.processing_job lj ON lj.id=m.job_id
      WHERE p.id=proposal
        AND lj.subject_id::text = convert_from(p.value_bytes,'UTF8')::jsonb->>'subject_id'
      LIMIT 1),
    (SELECT a.job_id FROM public.processing_proposal p
       JOIN public.processing_attempt a ON a.id=p.attempt_id WHERE p.id=proposal))
$$;

-- A saved instruction may be relayed to a lot group's own lineage too: bind it by the lineage's
-- batch rather than a job's.
CREATE OR REPLACE FUNCTION require_session_instruction_binding() RETURNS trigger LANGUAGE plpgsql
  SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.kind='instruction' AND NOT EXISTS (
    SELECT 1 FROM public.capture_instruction i
      JOIN public.agent_session_lineage l ON l.batch_id=i.batch_id
    WHERE l.id=NEW.session_lineage_id
      AND i.id::text=NEW.payload->>'instruction_id'
      AND i.text=NEW.payload->>'text'
      AND i.group_id::text IS NOT DISTINCT FROM NEW.payload->>'group_id'
  ) THEN
    RAISE EXCEPTION 'session_instruction_binding_invalid' USING ERRCODE='23503';
  END IF;
  RETURN NEW;
END;
$$;

-- Each queue entry of a lot job has a generation: queueing advances it, and a claim, or a
-- failure found while claiming, applies only to the entry it read.
ALTER TABLE processing_job ADD COLUMN queue_generation bigint NOT NULL DEFAULT 0
  CHECK (queue_generation >= 0);

-- A lot job's work as one row: its current attempt, its own membership and input in it, and the
-- session lineage carrying it. Every per-lot reader takes the lot's input from here.
CREATE VIEW processing_lot_work WITH (security_invoker = true) AS
SELECT j.id AS job_id, j.batch_id, j.subject_id AS lot_id, j.stage, j.state AS job_state,
  j.revision, j.queue_generation, j.current_attempt_id AS attempt_id, a.state AS attempt_state,
  m.state AS membership_state, m.input_id, g.lineage_id AS group_lineage_id,
  COALESCE(g.lineage_id, j.id) AS session_lineage_id
FROM processing_job j
LEFT JOIN processing_attempt a ON a.id=j.current_attempt_id
LEFT JOIN processing_attempt_lot m ON m.attempt_id=j.current_attempt_id AND m.job_id=j.id
LEFT JOIN processing_lot_group g ON g.attempt_id=j.current_attempt_id;

-- Each Start fresh of a lot, which earns it a failure retry again.
CREATE TABLE processing_lot_restart (
  job_id uuid NOT NULL REFERENCES processing_job(id) ON DELETE RESTRICT,
  restarted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX processing_lot_restart_job ON processing_lot_restart(job_id, restarted_at);
CREATE TRIGGER processing_lot_restart_immutable BEFORE UPDATE OR DELETE ON processing_lot_restart
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();
