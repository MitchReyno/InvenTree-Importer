-- A location keeps its path when read too, so two that share a name can be told apart.
ALTER TABLE capture_observation
  DROP CONSTRAINT capture_observation_check,
  ADD CONSTRAINT capture_observation_path_check
    CHECK(path IS NULL OR (model IN ('category','location') AND char_length(path) BETWEEN 1 AND 250));
