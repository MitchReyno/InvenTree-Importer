# Capability delta

## ADDED Requirements

### Requirement: A location observation keeps its path

An observation of a location SHALL also keep its path, as InvenTree gave it. A path that changed later SHALL NOT make a prepared or approved plan stale. An observation without one SHALL stay usable.

#### Scenario: Location read into a batch

- **GIVEN** InvenTree has "Drawer 4" at "Bench/Drawer 4"
- **WHEN** it is read into a batch
- **THEN** the batch's observation has that name and path
