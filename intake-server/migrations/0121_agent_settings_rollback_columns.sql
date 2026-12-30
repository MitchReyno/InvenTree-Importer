-- A build from before independent providers read these; each provider's own row holds them now.
ALTER TABLE agent_settings
  DROP COLUMN provider,
  DROP COLUMN authentication,
  DROP COLUMN model;
