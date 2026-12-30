-- A Research session's lookups cover InvenTree's tags too, for the tags it suggests when Auto is on.
-- One asks for the tags whose names hold its words, or with none for every tag, and ends with up to
-- 100 matches. A tag is never read into the batch. Every earlier row meets the new checks.
ALTER TABLE agent_catalogue_lookup
  DROP CONSTRAINT agent_catalogue_lookup_model_check,
  ADD CONSTRAINT agent_catalogue_lookup_model_check
    CHECK (model IN ('category','parameter_template','category_parameter','company','tag')),
  DROP CONSTRAINT agent_catalogue_lookup_asks_check,
  ADD CONSTRAINT agent_catalogue_lookup_asks_check CHECK (
    CASE WHEN model='tag' THEN num_nonnulls(pk,category) = 0
    ELSE num_nonnulls(query,pk,category) = 1
      AND (category IS NULL OR model='category_parameter')
      AND (query IS NULL OR model<>'category_parameter')
    END
  ),
  DROP CONSTRAINT agent_catalogue_lookup_matches_check,
  ADD CONSTRAINT agent_catalogue_lookup_matches_check CHECK (
    jsonb_array_length(matches) <= CASE WHEN category IS NULL AND model<>'tag' THEN 25 ELSE 100 END
  );

-- What a session's InvenTree searches had established about each tag it suggested, in the order of
-- the output's tags. Null for an output that suggests none.
ALTER TABLE processing_proposal ADD COLUMN tag_checks text[] CHECK (
  cardinality(tag_checks) BETWEEN 1 AND 8
  AND tag_checks <@ ARRAY['checked','name_exists','unchecked']
);
