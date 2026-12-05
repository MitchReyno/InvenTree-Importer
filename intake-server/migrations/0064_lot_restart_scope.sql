-- A replacement or retry keeps its effective Match authority on the generation being claimed.
-- A fresh queue generation replaces the scope. Historical attempts retain their sealed inputs.
ALTER TABLE processing_job ADD COLUMN retry_match jsonb;
