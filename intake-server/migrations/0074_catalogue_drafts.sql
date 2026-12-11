-- A batch's catalogue drafts: categories, parameter templates, category-template links and
-- manufacturers the operator made in Capture or Review. The identity fixes each draft's kind;
-- every change adds a version, and a draft is retired, never deleted, so history stays intact.
CREATE TABLE capture_catalogue_draft_identity (
  batch_id uuid NOT NULL REFERENCES capture_batch(id),
  draft_id uuid NOT NULL,
  kind text NOT NULL CHECK(kind IN ('category','parameter_template','category_parameter','manufacturer')),
  actor_id uuid NOT NULL REFERENCES operator(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(batch_id,draft_id),
  UNIQUE(batch_id,draft_id,kind)
);
CREATE TABLE capture_catalogue_draft (
  id uuid PRIMARY KEY,
  batch_id uuid NOT NULL,
  draft_id uuid NOT NULL,
  kind text NOT NULL,
  version bigint NOT NULL CHECK(version>0),
  value jsonb NOT NULL CHECK(jsonb_typeof(value)='object'),
  retired boolean NOT NULL,
  actor_id uuid NOT NULL REFERENCES operator(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(batch_id,draft_id,version),
  FOREIGN KEY(batch_id,draft_id,kind) REFERENCES capture_catalogue_draft_identity(batch_id,draft_id,kind)
);
CREATE INDEX capture_catalogue_draft_latest ON capture_catalogue_draft(batch_id,draft_id,version DESC);
CREATE TRIGGER capture_catalogue_draft_identity_immutable BEFORE UPDATE OR DELETE ON capture_catalogue_draft_identity
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();
CREATE TRIGGER capture_catalogue_draft_immutable BEFORE UPDATE OR DELETE ON capture_catalogue_draft
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();
