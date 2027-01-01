-- How the app decides agent values: what a Low Examine value in a field that asks does, and
-- which optional stock fields are important. MPN and manufacturer always are, so are not stored.
ALTER TABLE agent_settings
  ADD COLUMN low_confidence text NOT NULL DEFAULT 'provisional'
    CHECK (low_confidence IN ('provisional','holding')),
  ADD COLUMN important_fields jsonb NOT NULL DEFAULT '["quantity"]'::jsonb
    CHECK (
      jsonb_typeof(important_fields)='array'
      AND important_fields <@ '["quantity","packaging","date_code","condition"]'::jsonb
    );
