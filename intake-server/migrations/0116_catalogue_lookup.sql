-- A Research session's lookups cover InvenTree's companies as well as its categories, so the table
-- takes the catalogue's name and each request says which kind it asks for (`model`).
ALTER TABLE agent_category_lookup RENAME TO agent_catalogue_lookup;
ALTER INDEX agent_category_lookup_pending RENAME TO agent_catalogue_lookup_pending;
ALTER INDEX agent_category_lookup_attempt RENAME TO agent_catalogue_lookup_attempt;
ALTER TABLE agent_catalogue_lookup RENAME COLUMN category_pk TO pk;
-- Every earlier request asked for a category.
ALTER TABLE agent_catalogue_lookup ADD COLUMN model text NOT NULL DEFAULT 'category'
  CHECK (model IN ('category','company'));
ALTER TABLE agent_catalogue_lookup ALTER COLUMN model DROP DEFAULT;

DROP TRIGGER agent_category_lookup_guard ON agent_catalogue_lookup;
DROP FUNCTION guard_category_lookup();
CREATE FUNCTION guard_catalogue_lookup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state <> 'pending' THEN
    RAISE EXCEPTION 'catalogue_lookup_settled' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER agent_catalogue_lookup_guard BEFORE UPDATE ON agent_catalogue_lookup
  FOR EACH ROW EXECUTE FUNCTION guard_catalogue_lookup();

-- Research's packs and guide say to search InvenTree for the maker before proposing a new company,
-- and what to do with a name that is close but not the same. For templates and mappings the
-- vocabulary is still only what the batch has looked up. The rows are immutable, so their triggers
-- are off for these statements only; a Research session sealed under an old digest is refused at
-- claim.
ALTER TABLE processing_stage_instructions DISABLE TRIGGER processing_stage_instructions_immutable;

UPDATE processing_stage_instructions AS pack
SET instruction_bytes=convert_to(changed.text,'UTF8'),
    instruction_digest=sha256(convert_to(changed.text,'UTF8'))
FROM (
  SELECT profile_id, stage, replace(replace(replace(replace(
    convert_from(instruction_bytes,'UTF8'),
    'searches InvenTree for categories.',
    'searches InvenTree for categories and companies.'
  ),
    'for one without, send category with its pk, alone, to get it.',
    'for one without, send its kind and pk alone to get it.'
  ),
    '- manufacturer and MPN: only when a source establishes them, as the vocabulary names the company, or proposed_new.',
    '- manufacturer and MPN: only when a source establishes them, as the vocabulary names the company, or proposed_new. When the vocabulary lacks the maker, search InvenTree before proposing a new one: read_vocabulary with kind company and the maker''s name, then its shorter or older names. Cite a match that is the same company, as you do a category. When one may be the same but you can''t tell, get its reference anyway, propose yours as new and name the other first in your reason, so the operator can choose. If InvenTree can''t be searched, carry on and say in your reason that it wasn''t checked.'
  ),
    'For templates and companies the vocabulary is only what the batch has looked up, so say the record wasn''t in it, not that the inventory lacks it. For a category, say whether InvenTree was searched.',
    'For templates the vocabulary is only what the batch has looked up, so say the record wasn''t in it, not that the inventory lacks it. For a category or company, say whether InvenTree was searched.'
  ) AS text
  FROM processing_stage_instructions
  WHERE profile_id IN ('shared-vm-agent/4','native-agent/3') AND stage='research'
) AS changed
WHERE pack.profile_id=changed.profile_id AND pack.stage=changed.stage;

ALTER TABLE processing_stage_instructions ENABLE TRIGGER processing_stage_instructions_immutable;

ALTER TABLE processing_stage_guide DISABLE TRIGGER processing_stage_guide_immutable;

UPDATE processing_stage_guide AS guide
SET text_bytes=convert_to(changed.text,'UTF8'),
    text_digest=sha256(convert_to(changed.text,'UTF8'))
FROM (
  SELECT profile_id, stage, section, replace(replace(replace(
    convert_from(text_bytes,'UTF8'),
    'gets one when you send category with its pk, alone. One marked parent_only can''t hold a Part.',
    'gets one when you send its kind and pk alone. One marked parent_only can''t hold a Part.' || E'\n' || '- With kind company, a search looks in InvenTree''s companies, also without endings such as Corporation or Ltd. Check a match with another name against a source, not by its likeness. One marked not_manufacturer isn''t set up as a manufacturer; cite it if it is the maker. Only when you can''t get its reference, propose it as new and name it first in your reason.'
  ),
    '- For templates, mappings and companies, the vocabulary holds only',
    '- For templates and mappings, the vocabulary holds only'
  ),
    'When nothing fits, propose_new with why, and list the gap in config_gaps (a category, a parameter template, a company), saying it wasn''t in the batch''s vocabulary rather than that the inventory lacks it.',
    'When nothing fits, use proposed_new with why for a category or company, and null for a template or mapping. List a missing category, template or company in config_gaps, saying the vocabulary lacks it, not that the inventory does.'
  ) AS text
  FROM processing_stage_guide
  WHERE profile_id IN ('shared-vm-agent/4','native-agent/3')
    AND stage='research' AND section='vocabulary-and-gaps'
) AS changed
WHERE guide.profile_id=changed.profile_id AND guide.stage=changed.stage
  AND guide.section=changed.section;

ALTER TABLE processing_stage_guide ENABLE TRIGGER processing_stage_guide_immutable;
