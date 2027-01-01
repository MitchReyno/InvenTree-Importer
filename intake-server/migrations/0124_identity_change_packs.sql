-- Research's and Images' stage packs say what to do when a lot's identity changes: stop work on it,
-- then decide on each output and question once told what it is now. The rows are immutable, so their
-- trigger is off for this statement only; a session sealed under an old digest is refused at claim.
ALTER TABLE processing_stage_instructions DISABLE TRIGGER processing_stage_instructions_immutable;

UPDATE processing_stage_instructions AS pack
SET instruction_bytes=convert_to(changed.text,'UTF8'),
    instruction_digest=sha256(convert_to(changed.text,'UTF8'))
FROM (
  SELECT packs.profile_id, packs.stage, replace(
    convert_from(packs.instruction_bytes,'UTF8'),
    'Telling the operator' || E'\n',
    added.text || 'Telling the operator' || E'\n'
  ) AS text
  FROM processing_stage_instructions AS packs
  JOIN (VALUES
    ('research', 'When a lot''s identity changes
- An inbox item with identity_hold says the lot''s identity is no longer current. Do nothing more on that lot: a publication, question or flag about it is refused. Finish your work on the other lots. An item about what went stale says what changed. The lot stays with you, though it may wait a long time.
- When you can go on with it, an inbox item says so and gives what changed in its identity. Acknowledge that item (read_inbox again) and read the lot again before you publish, and cite its identity as it is now.
- For each output the item lists, check it against the new identity and publish it again, whole, keeping what still holds and changing what doesn''t.
- For each open question the item lists, call close_question with a reason if the change answered it, made it invalid or made it redundant. Leave the others open: the operator''s answer still reaches you. You can ask a closed question again.

'),
    ('images', 'When a lot''s identity changes
- An inbox item with identity_hold says the lot''s identity is no longer current. Do nothing more on that lot: a publication, question or flag about it is refused. Finish your work on the other lots. An item about what went stale says what changed. The lot stays with you, though it may wait a long time.
- When you can go on with it, an inbox item says so and gives what changed in its identity. Acknowledge that item (read_inbox again) and read the lot again before you publish, and look again at the regions of its observations.
- For each output the item lists, check it against the new identity and publish it again, whole, keeping what still holds and changing what doesn''t.
- For each open question the item lists, call close_question with a reason if the change answered it, made it invalid or made it redundant. Leave the others open: the operator''s answer still reaches you. You can ask a closed question again.

')
  ) AS added(stage, text) ON added.stage=packs.stage
  WHERE packs.profile_id IN ('shared-vm-agent/4','native-agent/3')
) AS changed
WHERE pack.profile_id=changed.profile_id AND pack.stage=changed.stage;

ALTER TABLE processing_stage_instructions ENABLE TRIGGER processing_stage_instructions_immutable;
