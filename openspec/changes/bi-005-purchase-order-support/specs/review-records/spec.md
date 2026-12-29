# Capability delta

## ADDED Requirements

### Requirement: A new supplier can be chosen for a Part

A supplier drafted in the batch SHALL be offered wherever one of its Parts chooses a supplier, marked as new, and SHALL be listed under Companies. Once a round has made it, both SHALL show it as created.

#### Scenario: Chosen for a new Part

- **GIVEN** a supplier typed in Capture and a new Part
- **WHEN** the operator opens the Part's supplier picker
- **THEN** the new supplier is offered, and choosing it lets a supplier part number be entered

#### Scenario: After the round

- **GIVEN** a round that made the supplier
- **WHEN** Records opens
- **THEN** the supplier is shown as created, not as new

### Requirement: Placeholder numbers are shown as placeholders

A supplier part number that the app made up SHALL be shown as "Placeholder" beside the number, wherever Review or Changes shows it, and never as the supplier's own number.

#### Scenario: Placeholder in Records

- **GIVEN** a Part whose planned supplier part has a placeholder number
- **WHEN** Records shows it
- **THEN** it reads Placeholder beside the number, and says that the supplier gave none
