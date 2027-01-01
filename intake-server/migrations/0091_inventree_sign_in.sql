-- An InvenTree user allowed to act as an operator. The issuer, client, target and context are part
-- of it, because a user ID means something only within one InvenTree database.
CREATE TABLE operator_identity (
  id uuid PRIMARY KEY,
  operator_id uuid NOT NULL REFERENCES operator(id) ON DELETE RESTRICT,
  issuer text NOT NULL CHECK (length(issuer) BETWEEN 1 AND 2048),
  client_id text NOT NULL CHECK (length(client_id) BETWEEN 1 AND 255),
  subject text NOT NULL CHECK (subject ~ '^[1-9][0-9]{0,18}$'),
  target_id uuid NOT NULL,
  target_context_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (operator_id, issuer, client_id, subject, target_id, target_context_id),
  FOREIGN KEY (target_id, target_context_id) REFERENCES target_context(target_id, id) ON DELETE RESTRICT
);
CREATE TRIGGER operator_identity_immutable BEFORE UPDATE OR DELETE ON operator_identity
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();

-- A sign-in in progress, used once by the browser that started it.
CREATE TABLE access_login (
  state_hash bytea PRIMARY KEY CHECK (octet_length(state_hash) = 32),
  browser_hash bytea NOT NULL CHECK (octet_length(browser_hash) = 32),
  nonce text NOT NULL CHECK (length(nonce) BETWEEN 32 AND 128),
  verifier text NOT NULL CHECK (length(verifier) BETWEEN 43 AND 128),
  public_origin text NOT NULL CHECK (length(public_origin) BETWEEN 1 AND 2048),
  return_path text NOT NULL CHECK (length(return_path) BETWEEN 1 AND 2048 AND left(return_path, 1) = '/'),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX access_login_created ON access_login (created_at);

-- A signed-in browser. The session ID is never stored, only its hash, and the InvenTree tokens are
-- encrypted with a key kept outside the database. Archives leave out the rows of both tables.
CREATE TABLE access_session (
  id_hash bytea PRIMARY KEY CHECK (octet_length(id_hash) = 32),
  identity_id uuid NOT NULL REFERENCES operator_identity(id) ON DELETE RESTRICT,
  key_id bytea NOT NULL CHECK (octet_length(key_id) = 16),
  sealed_tokens bytea NOT NULL CHECK (octet_length(sealed_tokens) BETWEEN 29 AND 16384),
  token_expires_at timestamptz NOT NULL,
  -- Set before a refresh is sent. While it is set the stored refresh token is never sent again.
  refresh_started_at timestamptz,
  created_at timestamptz NOT NULL,
  last_used_at timestamptz NOT NULL
);
