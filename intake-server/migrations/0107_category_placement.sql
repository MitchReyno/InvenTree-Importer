-- A category's place in InvenTree's tree when it was read, so two that share a name can be told
-- apart, and whether it holds only subcategories, since InvenTree refuses a Part in one. Null for
-- the other models and for a category read before these columns were added.
ALTER TABLE capture_observation
  ADD COLUMN path text CHECK(path IS NULL OR (model='category' AND char_length(path) BETWEEN 1 AND 250)),
  ADD COLUMN structural boolean CHECK(structural IS NULL OR model='category');
