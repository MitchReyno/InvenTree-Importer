-- Examine's stage packs say what an override means: the operator's value stands, and only new
-- evidence that conflicts makes the field worth publishing again. The rows are immutable, so their
-- trigger is off for this statement only; a session sealed under an old digest is refused at claim.
ALTER TABLE processing_stage_instructions DISABLE TRIGGER processing_stage_instructions_immutable;

UPDATE processing_stage_instructions AS pack
SET instruction_bytes=convert_to(changed.text,'UTF8'),
    instruction_digest=sha256(convert_to(changed.text,'UTF8'))
FROM (
  SELECT profile_id, stage, replace(
    convert_from(instruction_bytes,'UTF8'),
    E'\n\nReading the evidence\n',
    E'\n' || '- An inbox item with an override change says the operator''s value for a field of a lot replaced yours. Theirs stands: don''t publish that field again unless new evidence conflicts with it, and then say what you saw. Check what else rested on your value, in that lot and in related lots, and publish again only what that changes.' || E'\n\nReading the evidence\n'
  ) AS text
  FROM processing_stage_instructions
  WHERE profile_id IN ('shared-vm-agent/4','native-agent/3') AND stage='examine'
) AS changed
WHERE pack.profile_id=changed.profile_id AND pack.stage=changed.stage;

ALTER TABLE processing_stage_instructions ENABLE TRIGGER processing_stage_instructions_immutable;
