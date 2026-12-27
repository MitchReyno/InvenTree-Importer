-- Research's packs and guide say to search InvenTree for a category before proposing a new one,
-- how to cite one the batch doesn't hold, and to carry on when InvenTree can't be searched. For
-- templates, mappings and companies the vocabulary is still only what the batch has looked up. The
-- rows are immutable, so their triggers are off for these statements only; a Research session
-- sealed under an old digest is refused at claim.
ALTER TABLE processing_stage_instructions DISABLE TRIGGER processing_stage_instructions_immutable;

UPDATE processing_stage_instructions AS pack
SET instruction_bytes=convert_to(changed.text,'UTF8'),
    instruction_digest=sha256(convert_to(changed.text,'UTF8'))
FROM (
  SELECT profile_id, stage, replace(replace(replace(
    convert_from(instruction_bytes,'UTF8'),
    'read_vocabulary looks up the catalogue.',
    'read_vocabulary looks up the catalogue, and searches InvenTree for categories.'
  ),
    '- category: an existing category from the vocabulary with your reason and any alternative you considered, or proposed_new with a name and why none fits.',
    '- category: an existing category with your reason and any alternative you considered, or proposed_new with a name and why none fits. When none in the vocabulary fits, search InvenTree before proposing a new one: read_vocabulary with kind category and a word or two of the name, without quotes. Cite a match by its reference; for one without, send category with its pk, alone, to get it. Two categories can share a name, so go by the path. If InvenTree can''t be searched, carry on and say so in your reason.'
  ),
    'The vocabulary is only what the batch has looked up, so say the record wasn''t in it, not that the inventory lacks it.',
    'For templates and companies the vocabulary is only what the batch has looked up, so say the record wasn''t in it, not that the inventory lacks it. For a category, say whether InvenTree was searched.'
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
  SELECT profile_id, stage, section, replace(replace(
    convert_from(text_bytes,'UTF8'),
    'Choose an existing category over a new one; cite its reference.',
    'Choose an existing category over a new one; cite its reference.' || E'\n' || '- With kind category, a search also looks in InvenTree''s whole tree, by name and path. Search for a word or two of the name, without quotes; when more match than are listed, add a word. A match you want that has no reference gets one when you send category with its pk, alone. One marked parent_only can''t hold a Part.'
  ),
    '- The vocabulary holds only what this batch has looked up, so a record it lacks may still exist in InvenTree. When nothing in it fits,',
    '- For templates, mappings and companies, the vocabulary holds only what this batch has looked up, so a record it lacks may still exist in InvenTree. When nothing fits,'
  ) AS text
  FROM processing_stage_guide
  WHERE profile_id IN ('shared-vm-agent/4','native-agent/3')
    AND stage='research' AND section='vocabulary-and-gaps'
) AS changed
WHERE guide.profile_id=changed.profile_id AND guide.stage=changed.stage
  AND guide.section=changed.section;

ALTER TABLE processing_stage_guide ENABLE TRIGGER processing_stage_guide_immutable;
