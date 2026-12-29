-- Research's stage packs say to read the lot again before writing one of its values: a session is
-- told of a change only to a value it named, so what it read earlier may be out of date. The rows
-- are immutable, so their trigger is off for this statement only; a session sealed under an old
-- digest is refused at claim.
ALTER TABLE processing_stage_instructions DISABLE TRIGGER processing_stage_instructions_immutable;

UPDATE processing_stage_instructions AS pack
SET instruction_bytes=convert_to(changed.text,'UTF8'),
    instruction_digest=sha256(convert_to(changed.text,'UTF8'))
FROM (
  SELECT profile_id, stage, replace(replace(
    convert_from(instruction_bytes,'UTF8'),
    'Take these facts from it, not from Examine''s facts.',
    'Take these facts from it, not from Examine''s facts, an observation or a photo. Before you write one anywhere, even in a note, call read_lot and use the values entry it returns, which may be on a later page: the operator may have changed the value since you read it, and you are told only of changes to values you named. Leave out a value it gives as none, and suggest it with flag if it matters.'),
    'such as a description that says "reel of 5000", name each one you used',
    'such as a description that says "reel of 5000" or a note that gives the count, name each one you used'
  ) AS text
  FROM processing_stage_instructions
  WHERE profile_id IN ('shared-vm-agent/4','native-agent/3') AND stage='research'
) AS changed
WHERE pack.profile_id=changed.profile_id AND pack.stage=changed.stage;

ALTER TABLE processing_stage_instructions ENABLE TRIGGER processing_stage_instructions_immutable;
