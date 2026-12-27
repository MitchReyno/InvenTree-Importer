# Capability delta

## ADDED Requirements

### Requirement: A category observation keeps its path and kind

An observation of a category SHALL also keep the category's path and whether it holds only subcategories, as InvenTree gave them. Neither SHALL take part in comparing an observation with a later read, so moving or renaming a parent category doesn't make a prepared or approved plan stale. An observation without them SHALL stay usable.

#### Scenario: Parent renamed after the read

- **GIVEN** a batch that read "Diodes" at "Semiconductors/Diodes", and a Part using it
- **WHEN** "Semiconductors" is renamed in InvenTree and the lot is prepared
- **THEN** preparation reports no change to the category
