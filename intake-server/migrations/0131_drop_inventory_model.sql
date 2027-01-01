-- No agent session runs at the Inventory step, so its saved model choice was never used. The other
-- steps' choices and the revision stay.
UPDATE agent_settings SET stage_selections=stage_selections-'inventory'
  WHERE stage_selections ? 'inventory';
