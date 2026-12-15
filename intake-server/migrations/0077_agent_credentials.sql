-- Credential material stays in the guest. A hold and its receipt commit together.
CREATE TABLE agent_credential_owner (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  owner_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid()
);
INSERT INTO agent_credential_owner (singleton) VALUES (true);
CREATE TRIGGER agent_credential_owner_immutable BEFORE UPDATE OR DELETE ON agent_credential_owner
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();

CREATE TABLE agent_credential_hold (
  version_id text PRIMARY KEY CHECK (version_id ~ '^[0-9a-f]{32}$'),
  provider text NOT NULL CHECK (provider IN ('claude','codex')),
  authentication text NOT NULL CHECK (authentication IN ('subscription','api_key')),
  checked_at timestamptz(3) NOT NULL,
  expires_at timestamptz(3) NOT NULL CHECK (expires_at > checked_at),
  checked text NOT NULL CHECK (checked IN ('provider','shape_only','imported','unchecked')),
  model_count integer CHECK (model_count >= 0),
  state text NOT NULL CHECK (state IN ('held','released','adopted','retired','deleting','deleted')),
  changed_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  expired boolean NOT NULL DEFAULT false,
  UNIQUE (provider, authentication, version_id)
);

CREATE TABLE agent_credential_in_use (
  provider text NOT NULL CHECK (provider IN ('claude','codex')),
  authentication text NOT NULL CHECK (authentication IN ('subscription','api_key')),
  version_id text,
  changed_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (provider, authentication),
  FOREIGN KEY (provider, authentication, version_id)
    REFERENCES agent_credential_hold(provider, authentication, version_id)
);

CREATE SEQUENCE agent_credential_observer;

CREATE TABLE agent_credential_observed_default (
  provider text NOT NULL CHECK (provider IN ('claude','codex')),
  authentication text NOT NULL CHECK (authentication IN ('subscription','api_key')),
  version_id text CHECK (version_id ~ '^[0-9a-f]{32}$'),
  epoch text NOT NULL CHECK (epoch ~ '^[0-9a-f]{32}$'),
  generation bigint NOT NULL CHECK (generation >= 0),
  request_order bigint NOT NULL,
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (provider, authentication)
);

CREATE TABLE agent_attempt_credential (
  actor_id uuid NOT NULL,
  target_id uuid NOT NULL,
  target_context_id uuid NOT NULL,
  attempt_id uuid NOT NULL REFERENCES agent_session(attempt_id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('claude','codex')),
  authentication text NOT NULL CHECK (authentication IN ('subscription','api_key')),
  version_id text CHECK (version_id ~ '^[0-9a-f]{32}$'),
  turn_count bigint NOT NULL CHECK (turn_count >= 0),
  PRIMARY KEY(attempt_id,turn_count),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  outcome text CHECK (outcome IN ('accepted','refused')),
  outcome_at timestamptz,
  CHECK ((outcome IS NULL) = (outcome_at IS NULL))
);

-- Only the VM portions of the scope cache lose their meaning. Keep host reads and attempts.
UPDATE agent_model_catalog SET models=NULL,cli_version=NULL,source=NULL,read_at=NULL,
  read_in=NULL,sign_in_generation=NULL,stale_sign_in=false WHERE read_in='vm';
UPDATE agent_model_catalog SET attempt_in=NULL,attempted_at=NULL,failure=NULL WHERE attempt_in='vm';
UPDATE agent_model_catalog SET reading_in=NULL,reading_since=NULL WHERE reading_in='vm';
DELETE FROM agent_model_catalog WHERE read_in IS NULL AND attempt_in IS NULL
  AND reading_in IS NULL AND refresh_requested_at IS NULL;

CREATE TABLE agent_vm_model_catalog (
  provider text NOT NULL CHECK (provider IN ('claude','codex')),
  authentication text NOT NULL CHECK (authentication IN ('subscription','api_key')),
  version_id text NOT NULL CHECK (version_id ~ '^[0-9a-f]{32}$'),
  models jsonb CHECK (jsonb_typeof(models)='array' AND octet_length(models::text)<=65536),
  cli_version text CHECK (cli_version ~ '^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$'),
  source text CHECK (source IN ('cli','api')),
  read_at timestamptz(3),
  attempted_at timestamptz(3),
  failure text CHECK (failure IN ('timeout','guest_outdated','vm_unreachable','signed_out','malformed','unavailable','not_listed')),
  reading_since timestamptz(3),
  read_seq bigint NOT NULL DEFAULT 0,
  refresh_requested_at timestamptz(3),
  PRIMARY KEY(provider,authentication,version_id),
  CHECK ((models IS NULL) = (read_at IS NULL)),
  CHECK ((models IS NULL) = (source IS NULL))
);

-- Only the latest explicit Claude subscription check can affect readiness.
CREATE SEQUENCE agent_token_check_order;
CREATE TABLE agent_token_check (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  version_id text NOT NULL CHECK (version_id ~ '^[0-9a-f]{32}$'),
  request_order bigint NOT NULL,
  result text NOT NULL CHECK (result IN ('accepted','refused','missing','unavailable'))
);
