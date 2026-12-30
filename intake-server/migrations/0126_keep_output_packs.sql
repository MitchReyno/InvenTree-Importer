-- Research's and Images' stage packs say when to keep an earlier output with keep_output, when to
-- patch one and when to publish anew. The rows are immutable, so their trigger is off for this
-- statement only; a session sealed under an old digest is refused at claim.
ALTER TABLE processing_stage_instructions DISABLE TRIGGER processing_stage_instructions_immutable;

UPDATE processing_stage_instructions AS pack
SET instruction_bytes=convert_to(changed.text,'UTF8'),
    instruction_digest=sha256(convert_to(changed.text,'UTF8'))
FROM (
  SELECT packs.profile_id, packs.stage, replace(
    convert_from(packs.instruction_bytes,'UTF8'),
    '- For each output the item lists, check it against the new identity and publish it again, whole, keeping what still holds and changing what doesn''t.
',
    kept.text
  ) AS text
  FROM processing_stage_instructions AS packs
  JOIN (VALUES
    ('research', '- For each output the item lists, check it against the new identity:
  - when all of it still holds, call keep_output with its proposal_id alone;
  - when part of it is wrong, add a patch of only what the change made wrong, such as a value that belonged to the old part;
  - when most of it changes, publish a new one.
- A kept output moves to the new identity by itself. When another source it relied on has changed too, keep_output is refused and names it: if the output still holds, call it again with relies_on in full, citing what is current.
'),
    ('images', '- For each output the item lists, check it against the new identity:
  - when all of it still holds, call keep_output with its proposal_id alone;
  - when part of it is wrong, add a patch of only what the change made wrong, such as an image of something that is no longer this lot;
  - when most of it changes, publish a new one.
- A kept output moves to the new identity by itself. When an observation or another source it relied on has changed too, keep_output is refused and names it: if the output still holds, call it again with relies_on in full, citing what is current.
')
  ) AS kept(stage, text) ON kept.stage=packs.stage
  WHERE packs.profile_id IN ('shared-vm-agent/4','native-agent/3')
) AS changed
WHERE pack.profile_id=changed.profile_id AND pack.stage=changed.stage;

ALTER TABLE processing_stage_instructions ENABLE TRIGGER processing_stage_instructions_immutable;
