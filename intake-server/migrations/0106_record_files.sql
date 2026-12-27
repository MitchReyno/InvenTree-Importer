-- What a `/5` preparation knew of every record its plan may touch: who gave each value, and the
-- sources. The plan holds its digest.
CREATE TABLE manual_preparation_record_basis (
  preparation_id uuid PRIMARY KEY REFERENCES manual_preparation(id),
  basis_bytes bytea NOT NULL CHECK(octet_length(basis_bytes) BETWEEN 2 AND 1048576),
  basis_digest bytea NOT NULL CHECK(octet_length(basis_digest)=32),
  created_at timestamptz NOT NULL DEFAULT now()
);
-- One request to send a round's provenance files. The runner makes one when a dispatch of the
-- round ends (no actor), the operator makes the rest. At most one is open for a round.
CREATE TABLE executor_record_file_request (
  id uuid PRIMARY KEY,
  sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  run_id uuid NOT NULL REFERENCES executor_run(id),
  actor_id uuid REFERENCES operator(id),
  -- The round's latest dispatch when the request was made or last taken up.
  dispatch_sequence bigint NOT NULL,
  state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','sending','ended')),
  end_code text CHECK(end_code IN ('done','failed','stopped','cancelled','not_settled','unavailable','interrupted')),
  stop_requested boolean NOT NULL DEFAULT false,
  -- Why the runner can't send a queued one for now, as a queued dispatch's safe_code.
  wait_code text CHECK(wait_code ~ '^[a-z_]{1,64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  CHECK((state='ended')=(end_code IS NOT NULL)),
  CHECK((state='ended')=(ended_at IS NOT NULL)),
  CHECK(wait_code IS NULL OR state='queued'),
  UNIQUE(id,run_id)
);
CREATE UNIQUE INDEX executor_record_file_request_open ON executor_record_file_request(run_id) WHERE state<>'ended';
CREATE INDEX executor_record_file_request_run ON executor_record_file_request(run_id,sequence);
-- The runner reads every round's latest dispatch twice a second.
CREATE INDEX manual_dispatch_run ON manual_dispatch(run_id,sequence);
-- A provenance file, with the bytes every attempt sends. A record's latest file is the one sent.
CREATE TABLE executor_record_file (
  id uuid PRIMARY KEY,
  sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  run_id uuid NOT NULL,
  request_id uuid NOT NULL,
  record_model text NOT NULL CHECK(record_model IN ('part','manufacturerpart','supplierpart','stockitem','company')),
  record_pk text NOT NULL CHECK(record_pk ~ '^[1-9][0-9]{0,18}$'),
  -- The steps on the record and how each ended, so a later change is due another file.
  outcomes_digest bytea NOT NULL CHECK(octet_length(outcomes_digest)=32),
  follows_id uuid REFERENCES executor_record_file(id),
  name text NOT NULL CHECK(name ~ '^provenance-[0-9a-f]{8}-[0-9a-f]{12}[.]json$'),
  comment text NOT NULL CHECK(length(comment) BETWEEN 1 AND 250),
  file_bytes bytea NOT NULL CHECK(octet_length(file_bytes) BETWEEN 2 AND 262144),
  file_digest bytea NOT NULL CHECK(octet_length(file_digest)=32),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(request_id,run_id) REFERENCES executor_record_file_request(id,run_id),
  UNIQUE(id,run_id)
);
CREATE INDEX executor_record_file_run ON executor_record_file(run_id,sequence);
CREATE TABLE executor_record_file_intent (
  id uuid PRIMARY KEY,
  sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  file_id uuid NOT NULL,
  run_id uuid NOT NULL,
  kind text NOT NULL CHECK(kind IN ('read','list','upload','read_back','download')),
  request_bytes bytea NOT NULL CHECK(octet_length(request_bytes) BETWEEN 1 AND 8192),
  request_digest bytea NOT NULL CHECK(octet_length(request_digest)=32),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(file_id,run_id) REFERENCES executor_record_file(id,run_id),
  UNIQUE(id,file_id)
);
CREATE INDEX executor_record_file_intent_run ON executor_record_file_intent(run_id,sequence);
CREATE TABLE executor_record_file_result (
  intent_id uuid PRIMARY KEY REFERENCES executor_record_file_intent(id),
  outcome text NOT NULL CHECK(outcome IN ('response','transport_loss','proven_not_sent')),
  status integer CHECK(status BETWEEN 100 AND 599),
  -- Left out of a reply over 64 KiB, whose digest and size are kept.
  response_bytes bytea CHECK(octet_length(response_bytes)<=65536),
  response_digest bytea CHECK(octet_length(response_digest)=32),
  response_size bigint CHECK(response_size BETWEEN 0 AND 20979712),
  CHECK((outcome='response')=(status IS NOT NULL)),
  CHECK((outcome='response')=(response_digest IS NOT NULL AND response_size IS NOT NULL))
);
-- What a file's requests proved: it is attached, InvenTree holds something else, or its record is gone.
CREATE TABLE executor_record_file_check (
  intent_id uuid PRIMARY KEY REFERENCES executor_record_file_result(intent_id),
  file_id uuid NOT NULL,
  outcome text NOT NULL CHECK(outcome IN ('attached','changed','record_deleted')),
  remote_pk text CHECK(remote_pk ~ '^[1-9][0-9]{0,18}$'),
  FOREIGN KEY(intent_id,file_id) REFERENCES executor_record_file_intent(id,file_id),
  CHECK((outcome='record_deleted')=(remote_pk IS NULL))
);
DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['manual_preparation_record_basis','executor_record_file','executor_record_file_intent','executor_record_file_result','executor_record_file_check'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION reject_authority_change()',name||'_immutable',name);
  END LOOP;
END;
$$;
CREATE FUNCTION record_file_request_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- An operator who takes back a stop has asked for the files, so the request becomes theirs.
  IF TG_OP='DELETE' OR OLD.state='ended' OR (OLD.actor_id IS NOT NULL AND NEW.actor_id IS NULL) OR
    (to_jsonb(NEW)-ARRAY['actor_id','dispatch_sequence','state','end_code','stop_requested','wait_code','ended_at']) IS DISTINCT FROM
    (to_jsonb(OLD)-ARRAY['actor_id','dispatch_sequence','state','end_code','stop_requested','wait_code','ended_at']) THEN
    RAISE EXCEPTION 'immutable_record_file_request' USING ERRCODE='23000';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER executor_record_file_request_identity BEFORE UPDATE OR DELETE ON executor_record_file_request
  FOR EACH ROW EXECUTE FUNCTION record_file_request_identity();
-- A request's changes change what the round offers, so they move its revision. Its files don't.
CREATE TRIGGER executor_record_file_request_event AFTER INSERT OR UPDATE ON executor_record_file_request
  FOR EACH ROW EXECUTE FUNCTION manual_supported_projection_event();
