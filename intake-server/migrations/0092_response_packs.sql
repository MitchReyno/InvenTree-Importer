-- Every stage pack says how a session answers back: a question or a problem that holds its lot's
-- approval, a suggestion, and withdrawing a flag that no longer holds. The rows are immutable, so
-- their trigger is off for this statement only; a session sealed under an old digest is refused at
-- claim.
ALTER TABLE processing_stage_instructions DISABLE TRIGGER processing_stage_instructions_immutable;

UPDATE processing_stage_instructions AS pack
SET instruction_bytes=convert_to(changed.text,'UTF8'),
    instruction_digest=sha256(convert_to(changed.text,'UTF8'))
FROM (
  SELECT profile_id, stage, replace(
    convert_from(instruction_bytes,'UTF8'),
    E'\n\nGuides: ',
    replace(replace(E'\n\n' || 'Telling the operator
- Do your stage''s own work first: publish what changed, and let the operator''s value stand. Then tell them only what your outputs can''t say, in one or two plain sentences that name what you saw.
- When they must decide something before the lot is approved, and the app isn''t already asking it, ask with blocks_approval: true. The lot can''t be approved until they answer, so use it only when the answer changes what is added to InvenTree. Any other question leaves the lot free to be approved on your assumption.
- When something is wrong and there is nothing to choose between, call flag with kind: "problem", the lot, the fields it touches and what is wrong, such as {example}. The lot can''t be approved until they resolve it or you withdraw it.
- For another change worth making, call flag with kind: "suggestion". It never holds up approval.
- The first page of {read} lists in open_flags the flags you, or an earlier session of your stage, still have open. Read it when you start and after anything on the lot changes. When one no longer holds, call flag with withdraw and its id, and nothing else. A flag the operator resolved is settled: raise it again only for something new, in new words.' || E'\n\nGuides: ',
      '{read}', CASE stage WHEN 'examine' THEN 'read_batch' ELSE 'read_lot' END),
      '{example}', CASE stage
        WHEN 'examine' THEN 'a corrected count larger than the reel can hold'
        WHEN 'research' THEN 'the only datasheet you found being for another package'
        ELSE 'the only photo of the lot showing a different item' END)
  ) AS text
  FROM processing_stage_instructions
  WHERE profile_id IN ('shared-vm-agent/4','native-agent/3')
) AS changed
WHERE pack.profile_id=changed.profile_id AND pack.stage=changed.stage;

ALTER TABLE processing_stage_instructions ENABLE TRIGGER processing_stage_instructions_immutable;
