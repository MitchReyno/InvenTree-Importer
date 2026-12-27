# Capability delta

## ADDED Requirements

### Requirement: A category observation keeps its path

An observation of a category SHALL also keep the category's path as InvenTree gave it. The path is for telling categories apart. It SHALL NOT take part in comparing an observation with a later read, so moving or renaming a parent category doesn't make a prepared or approved plan stale. An observation without a path SHALL stay usable.

#### Scenario: Parent renamed after the read

- **GIVEN** a batch that read "Diodes" at "Semiconductors/Diodes", and a Part using it
- **WHEN** "Semiconductors" is renamed in InvenTree and the lot is prepared
- **THEN** preparation reports no change to the category
