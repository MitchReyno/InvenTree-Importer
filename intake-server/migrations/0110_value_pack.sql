-- Research's stage packs say how to use a lot's values: name each one an output rests on by its
-- reference, and publish again when one changes. The rows are immutable, so their trigger is off
-- for this statement only; a session sealed under an old digest is refused at claim.
ALTER TABLE processing_stage_instructions DISABLE TRIGGER processing_stage_instructions_immutable;

UPDATE processing_stage_instructions AS pack
SET instruction_bytes=convert_to(changed.text,'UTF8'),
    instruction_digest=sha256(convert_to(changed.text,'UTF8'))
FROM (
  SELECT profile_id, stage, replace(replace(
    convert_from(instruction_bytes,'UTF8'),
    E'\n\nModes: ',
    E'\n' || '- The values entry gives the lot''s quantity, packaging, date code and condition as they stand now, each with who gave it, how the app uses it (blank is not used) and a ref. The operator''s value stands over Examine''s. Take these facts from it, not from Examine''s facts. If your brief has no values entry, because the evidence behind it was removed, use none of them, unless an inbox item gave you a value and its ref: leave out what rests on them, relies_on.values, and quantity in relies_on.fields.' || E'\n\nModes: '),
    E'\n- Don''t propose a quantity, images or match decisions.',
    E'\n' || '- relies_on.values: when something you publish uses the lot''s quantity, packaging, date code or condition, such as a description that says "reel of 5000", name each one you used as {lot_id, field, ref}, copying the ref from the values entry. Name only what you used, because the output goes stale when one of them changes, and add quantity to relies_on.fields only when you used the quantity itself. Don''t cite Examine''s facts proposal, and give research-identity/1 no values.
- An inbox item with a value change says a value you used is different now, so the outputs of yours that used it are stale. It gives the value now and its new ref. Check what you wrote from the earlier value and publish the output again, whole, from the new one. When a publish is refused as stale because a value changed, read the lot again and cite its current ref.' || E'\n- Don''t propose a quantity, images or match decisions.'
  ) AS text
  FROM processing_stage_instructions
  WHERE profile_id IN ('shared-vm-agent/4','native-agent/3') AND stage='research'
) AS changed
WHERE pack.profile_id=changed.profile_id AND pack.stage=changed.stage;

ALTER TABLE processing_stage_instructions ENABLE TRIGGER processing_stage_instructions_immutable;
