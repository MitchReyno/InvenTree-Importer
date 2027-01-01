# Capability delta

## ADDED Requirements

### Requirement: Placeholder part numbers identify nothing

Match SHALL NOT use a placeholder supplier part number as a key, whether a lot, a proposal or InvenTree holds it, and SHALL NOT count two equal ones as agreement.

#### Scenario: Placeholder in InvenTree

- **GIVEN** a Part in InvenTree whose supplier part number is a placeholder, and a lot whose label was read as the same text
- **WHEN** Match searches
- **THEN** the number finds nothing, and the lot is searched by its other keys
