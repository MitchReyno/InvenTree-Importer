-- The models a Claude key or token check listed, kept apart from the hold because the worker
-- writes it before its reply, which is too small to carry a list. No secret; never updated.
CREATE TABLE agent_credential_check_list (
  version_id text PRIMARY KEY CHECK (version_id ~ '^[0-9a-f]{32}$'),
  provider text NOT NULL CHECK (provider = 'claude'),
  authentication text NOT NULL CHECK (authentication IN ('subscription','api_key')),
  models jsonb NOT NULL CHECK (jsonb_typeof(models)='array' AND octet_length(models::text)<=65536),
  written_at timestamptz(3) NOT NULL DEFAULT clock_timestamp()
);
