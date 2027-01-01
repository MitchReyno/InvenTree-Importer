-- A session can ask a question its lot isn't approved without, and flag a suggestion or a problem
-- on a lot. The question's state decides whether it blocks; the mark is never cleared.
ALTER TABLE processing_question ADD COLUMN blocks_approval boolean NOT NULL DEFAULT false;

-- `job_id` is the lineage that raised the flag: the lot's own job, or the lead's. It outlives the
-- attempt and any lot group, so the lineage's next session can withdraw the flag.
CREATE TABLE processing_lot_flag (
  id uuid PRIMARY KEY,
  batch_id uuid NOT NULL,
  lot_id uuid NOT NULL,
  job_id uuid NOT NULL,
  attempt_id uuid NOT NULL REFERENCES processing_attempt(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK(kind IN ('suggestion','problem')),
  fields text[] NOT NULL CHECK(cardinality(fields) BETWEEN 1 AND 5),
  text text NOT NULL CHECK(length(text) BETWEEN 1 AND 500),
  state text NOT NULL CHECK(state IN ('open','withdrawn','resolved')),
  raised_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  resolved_by uuid REFERENCES operator(id) ON DELETE RESTRICT,
  reason text CHECK(length(reason) BETWEEN 1 AND 500),
  FOREIGN KEY(batch_id,lot_id) REFERENCES capture_lot(batch_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(batch_id,job_id) REFERENCES processing_job(batch_id,id) ON DELETE RESTRICT,
  CHECK((state='open')=(closed_at IS NULL)),
  -- Only the operator resolves, and a problem only with a reason. A session's role can't name one.
  CHECK((state='resolved')=(resolved_by IS NOT NULL)),
  CHECK(reason IS NULL OR state='resolved'),
  CHECK(kind<>'problem' OR state<>'resolved' OR reason IS NOT NULL)
);
CREATE INDEX processing_lot_flag_lot ON processing_lot_flag(batch_id,lot_id);
-- A repeated flag is the one already raised, unless its lineage withdrew that.
CREATE UNIQUE INDEX processing_lot_flag_once ON processing_lot_flag(job_id,lot_id,kind,fields,text)
  WHERE state<>'withdrawn';
