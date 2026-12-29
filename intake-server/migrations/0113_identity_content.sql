-- What the lot's identity says, as a SHA-256 of its merged values: a new identity saying the same
-- keeps its revision. Null until the lot's next search request, which advances the revision once.
ALTER TABLE processing_match ADD COLUMN identity_content_digest bytea
  CHECK (octet_length(identity_content_digest) = 32);
