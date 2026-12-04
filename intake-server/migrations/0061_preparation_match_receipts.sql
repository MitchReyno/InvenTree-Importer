-- Older preparations keep their historical bytes. A new Match approval needs a sealed journal.
ALTER TABLE manual_preparation ADD COLUMN match_validation_digest bytea
  CHECK (octet_length(match_validation_digest) = 32);
