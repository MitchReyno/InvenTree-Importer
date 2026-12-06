-- The step's instructions saved when a lot job was queued, which its group seals at claim; a lot
-- group takes only lots queued with the same text. Null means none: queued with no instructions
-- saved, under a profile that seals none, or before this column.
ALTER TABLE processing_job ADD COLUMN step_instructions text
  CHECK (step_instructions IS NULL OR char_length(step_instructions) BETWEEN 1 AND 1000);
