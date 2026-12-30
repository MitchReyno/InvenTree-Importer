-- A Research session's lookups cover InvenTree's parameter templates and their links to categories
-- too. A listing of one category's links is a third kind of request (`category`): it ends with
-- matches, as a search does. A read of a link ends with its template's observation beside its own.
-- Every earlier row meets the new checks.
ALTER TABLE agent_catalogue_lookup
  ADD COLUMN category text CHECK (category ~ '^[1-9][0-9]{0,18}$'),
  ADD COLUMN template_observation_id uuid,
  ADD CONSTRAINT agent_catalogue_lookup_template_check CHECK (
    (template_observation_id IS NOT NULL)
      = (state='answered' AND pk IS NOT NULL AND model='category_parameter')
  ),
  DROP CONSTRAINT agent_catalogue_lookup_model_check,
  ADD CONSTRAINT agent_catalogue_lookup_model_check
    CHECK (model IN ('category','parameter_template','category_parameter','company')),
  DROP CONSTRAINT agent_category_lookup_state_check,
  ADD CONSTRAINT agent_catalogue_lookup_state_check CHECK (state IN
    ('pending','answered','not_found','parent_only','unusable','full','unavailable','expired')),
  DROP CONSTRAINT agent_category_lookup_matches_check,
  ADD CONSTRAINT agent_catalogue_lookup_matches_check
    CHECK (jsonb_array_length(matches) <= CASE WHEN category IS NULL THEN 25 ELSE 100 END),
  -- Links are listed by category, never searched for by words.
  DROP CONSTRAINT agent_category_lookup_check,
  ADD CONSTRAINT agent_catalogue_lookup_asks_check CHECK (
    num_nonnulls(query,pk,category) = 1
    AND (category IS NULL OR model='category_parameter')
    AND (query IS NULL OR model<>'category_parameter')
  ),
  DROP CONSTRAINT agent_category_lookup_check2,
  ADD CONSTRAINT agent_catalogue_lookup_results_check CHECK (
    num_nonnulls(matches,total) = CASE WHEN state='answered' AND pk IS NULL THEN 2 ELSE 0 END
  );

-- Research's packs and guide say to list the templates InvenTree links to the category, and to
-- search for others, before a parameter goes without one. The guide has no room left for it in
-- `vocabulary-and-gaps`, so it gets a section of its own. The rows are immutable, so their triggers
-- are off for these statements only; a Research session sealed under an old digest is refused at
-- claim.
ALTER TABLE processing_stage_instructions DISABLE TRIGGER processing_stage_instructions_immutable;

UPDATE processing_stage_instructions AS pack
SET instruction_bytes=convert_to(changed.text,'UTF8'),
    instruction_digest=sha256(convert_to(changed.text,'UTF8'))
FROM (
  SELECT profile_id, stage, replace(replace(replace(replace(
    convert_from(instruction_bytes,'UTF8'),
    'searches InvenTree for categories and companies.',
    'searches InvenTree for categories, parameter templates and companies.'
  ),
    'Use the template and category mapping from the vocabulary when one exists.',
    'Cite the template and its category mapping. When the vocabulary lacks them, list the templates InvenTree links to your category with read_vocabulary, then search it for others by name, as the parameter-templates section says; read that first. If InvenTree can''t be searched, cite the template you have a reference for, with a null category_mapping, or a null template if you have none, and say in config_gaps that it wasn''t checked.'
  ),
    'For templates the vocabulary is only what the batch has looked up, so say the record wasn''t in it, not that the inventory lacks it. For a category or company, say whether InvenTree was searched.',
    'The vocabulary is only what the batch has looked up, so say whether InvenTree was searched, and never that it lacks a record you couldn''t look for.'
  ),
    'logo-look-alikes, same-part.',
    'logo-look-alikes, same-part, parameter-templates.'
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
  SELECT profile_id, stage, section, replace(replace(replace(replace(
    convert_from(text_bytes,'UTF8'),
    '- A parameter with a template but no mapping to the chosen category can still be proposed; the operator decides.' || E'\n',
    ''
  ),
    '- For templates and mappings, the vocabulary holds only what this batch has looked up,',
    '- For templates, see parameter-templates. The vocabulary holds only what this batch has looked up,'
  ),
    'in config_gaps, saying the vocabulary lacks it, not that the inventory does.',
    'in config_gaps, saying whether InvenTree was searched.'
  ),
    'check every template in the vocabulary: reusing',
    'check the category''s linked templates and search for others: reusing'
  ) AS text
  FROM processing_stage_guide
  WHERE profile_id IN ('shared-vm-agent/4','native-agent/3')
    AND stage='research' AND section='vocabulary-and-gaps'
) AS changed
WHERE guide.profile_id=changed.profile_id AND guide.stage=changed.stage
  AND guide.section=changed.section;

ALTER TABLE processing_stage_guide ENABLE TRIGGER processing_stage_guide_immutable;

INSERT INTO processing_stage_guide(profile_id,stage,section,position,title,text_bytes,text_digest)
SELECT profile_id, 'research', 'parameter-templates', last+1,
  'finding a parameter''s template and its category mapping',
  convert_to(text,'UTF8'), sha256(convert_to(text,'UTF8'))
FROM (
  SELECT profile_id, max(position) AS last FROM processing_stage_guide
  WHERE profile_id IN ('shared-vm-agent/4','native-agent/3') AND stage='research'
  GROUP BY profile_id
) AS profile, (VALUES (
'- Settle the category first. Then list the templates InvenTree links to it: read_vocabulary with kind category_parameter and category, its pk, and nothing else. Use an existing category''s pk; a new one has no links yet.
- Each result is a link: its own pk, the template''s name and units, and template, the template''s pk. Choose those your sources give values for.
- To cite one, send kind category_parameter and the link''s pk alone. The answer has two entries: cite one as the template and the other as the category_mapping. When a result already shows the references you need, use them and make no call.
- One marked inherited is linked to a category above. Cite its template with a null category_mapping. If it shows no template_reference, get one with kind parameter_template and the template''s pk alone.
- For a value no linked template fits, search kind parameter_template for a word or two of the name, then for other names it may have. If the match shows no reference, get one by its pk. Cite it with a null category_mapping. The operator decides about the link.
- One marked unusable is disabled or isn''t for Parts. Don''t cite it.
- Check the units fit your value.
- A batch has room for a limited number of templates, and your lookups are limited, so get only those you will cite. Lots of one category share them.
- When you can''t get a link but have its template''s reference, cite the template with a null category_mapping.
- When none fits, give the parameter a null template and list the gap. When you can''t get the reference of one you found, do the same and name it, with its pk, in the gap. When InvenTree couldn''t be searched, say so there.'
)) AS section(text);
