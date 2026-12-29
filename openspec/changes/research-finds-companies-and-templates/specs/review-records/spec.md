# Capability delta

## ADDED Requirements

### Requirement: A maker is filled from Match only by its name

When Research gives no manufacturer for a Part or any of its lots, Records SHALL fill one from the lot's merged identity only when exactly one manufacturer the batch has read has that name, apart from trade and legal endings such as "Corporation". When Research gives one that is new, or an existing one that can't be used as a manufacturer, Records SHALL NOT fill another in its place. The operator then chooses.

#### Scenario: Another maker with the same first word

- **GIVEN** a lot whose merged identity names "National Semiconductor", in a batch that has read only "National Instruments"
- **WHEN** Records proposes values for its Part
- **THEN** no manufacturer is filled in

#### Scenario: Research read a close match and proposed a new maker

- **GIVEN** a batch in which Research read "National Semiconductor Corporation", then proposed "National Semiconductor" as new because it couldn't tell whether they are the same
- **WHEN** the operator confirms every proposed value
- **THEN** the Part gets no manufacturer until the operator chooses one

#### Scenario: Research chose a company that isn't a manufacturer

- **GIVEN** Research citing "Rockby Electronics", which InvenTree has as a supplier only, in a batch that also holds a manufacturer named "Rockby"
- **WHEN** Records proposes values for the Part
- **THEN** "Rockby" is not filled in

#### Scenario: Two lots of one Part

- **GIVEN** a Part with two lots, where Research gives no manufacturer for one and a new manufacturer for the other
- **WHEN** Records proposes values for the Part
- **THEN** no manufacturer is filled in, whichever lot comes first
