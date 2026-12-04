-- The operator's confirmation of a key parameter fill on a `/7` lot decided as fill what's missing:
-- the value approval may write into the existing Part's empty parameter, from Research's proposal
-- or typed by the operator. The latest row per lot, Part and template is the current one, and a
-- null value clears it. Append-only; earlier rows stay as history.
CREATE TABLE capture_fill_confirmation (
  id uuid PRIMARY KEY,
  batch_id uuid NOT NULL,
  lot_id uuid NOT NULL,
  part_pk bigint NOT NULL CHECK(part_pk>0),
  template_pk bigint NOT NULL CHECK(template_pk>0),
  value text CHECK(value IS NULL OR length(value) BETWEEN 1 AND 256),
  source_kind text NOT NULL CHECK(source_kind IN ('proposal','operator')),
  source_proposal_id uuid,
  revision bigint NOT NULL CHECK(revision>0),
  actor_id uuid NOT NULL REFERENCES operator(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK((source_kind='proposal') = (source_proposal_id IS NOT NULL)),
  CHECK(value IS NOT NULL OR source_kind='operator'),
  UNIQUE(lot_id,part_pk,template_pk,revision),
  FOREIGN KEY(batch_id,lot_id) REFERENCES capture_lot(batch_id,id)
);
CREATE INDEX capture_fill_confirmation_lot ON capture_fill_confirmation(batch_id,lot_id,part_pk,template_pk,revision DESC);
CREATE TRIGGER capture_fill_confirmation_immutable BEFORE UPDATE OR DELETE ON capture_fill_confirmation
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();

-- The identifiers a Part choice confirms for Match: a draft's MPN with its maker and SKU with its
-- supplier, as a digest. Null for anything but a draft.
CREATE FUNCTION processing_match_part_identifiers(choice jsonb) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN choice->>'mode' = 'create'
    THEN encode(sha256(convert_to(jsonb_build_object(
      'mpn', choice->'spec'->'manufacturer'->>'mpn',
      'manufacturer_pk', choice->'spec'->'manufacturer'->'company'->>'pk',
      'sku', choice->'spec'->'supplier'->>'sku',
      'supplier_pk', choice->'spec'->'supplier'->'company'->>'pk')::text, 'UTF8')), 'hex')
  END
$$;
REVOKE ALL ON FUNCTION processing_match_part_identifiers(jsonb) FROM PUBLIC;

-- An Examine lot's own proposed Part, confirmed (`start_part`) with identifiers its merged
-- identity already had: the new draft and the identifiers it confirmed then. Append-only.
CREATE TABLE processing_match_own_part (
  lot_id uuid NOT NULL REFERENCES processing_match(lot_id) ON DELETE RESTRICT,
  part_subject_id uuid NOT NULL REFERENCES capture_part(id) ON DELETE RESTRICT,
  identifiers text NOT NULL CHECK (identifiers ~ '^[0-9a-f]{64}$'),
  identity_revision bigint NOT NULL CHECK (identity_revision >= 1),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (lot_id, part_subject_id)
);
CREATE TRIGGER processing_match_own_part_immutable BEFORE UPDATE OR DELETE ON processing_match_own_part
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();

-- Mitch's decision (2026-11-30): an Examine lot on its own confirmed draft, while the draft
-- confirms the same identifiers, is bound as a lot with no Part, since it is what Match searched.
-- Another draft, other identifiers or an existing Part is a different binding.
CREATE OR REPLACE FUNCTION processing_match_binding(lot uuid) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN own.confirmed
    THEN jsonb_build_object('part_subject_id', NULL, 'part_pk', NULL, 'operator', false, 'draft', NULL)
    ELSE jsonb_build_object(
      'part_subject_id', l.part_subject_id,
      'part_pk', CASE WHEN c.value->>'mode' = 'set' THEN c.value->'value'->>'pk' END,
      'operator', o.operator,
      'draft', CASE
        WHEN o.operator AND c.value->>'mode' = 'create'
        THEN encode(sha256(convert_to(jsonb_build_object(
          'name', c.value->'spec'->>'name',
          'mpn', c.value->'spec'->'manufacturer'->>'mpn',
          'manufacturer_pk', c.value->'spec'->'manufacturer'->'company'->>'pk',
          'sku', c.value->'spec'->'supplier'->>'sku',
          'supplier_pk', c.value->'spec'->'supplier'->'company'->>'pk')::text, 'UTF8')), 'hex')
      END)
  END
  FROM public.capture_lot l
  CROSS JOIN LATERAL (
    SELECT l.origin <> 'agent' AND NOT EXISTS (
      SELECT 1 FROM public.capture_lot_evidence_observation e
      WHERE e.lot_id = l.id AND e.status = 'active') AS operator
  ) o
  LEFT JOIN LATERAL (
    SELECT s.value FROM public.capture_selection s
    WHERE s.subject_id = l.part_subject_id AND s.field = 'choice'
    ORDER BY s.version DESC LIMIT 1
  ) c ON true
  CROSS JOIN LATERAL (
    SELECT NOT o.operator AND EXISTS (
      SELECT 1 FROM public.processing_match_own_part p
      WHERE p.lot_id = l.id AND p.part_subject_id = l.part_subject_id
        AND p.identifiers = public.processing_match_part_identifiers(c.value)) AS confirmed
  ) own
  WHERE l.id = lot
$$;

-- An operator lot set to an existing Part is decided by that choice, with no search: pass 3
-- validates it as such.
ALTER TABLE manual_match_validation DROP CONSTRAINT manual_match_validation_kind_check;
ALTER TABLE manual_match_validation ADD CONSTRAINT manual_match_validation_kind_check
  CHECK (kind IN ('search', 'no_searchable_key', 'operator_choice'));
