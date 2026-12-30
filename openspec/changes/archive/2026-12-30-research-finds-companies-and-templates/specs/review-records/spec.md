# Capability delta

## ADDED Requirements

### Requirement: Match fills a maker only by its name, and only when no catalogue proposal gives one

Records SHALL fill a Part's manufacturer from its lots' merged identities only when all of these hold:

- no current `research/1` proposal about the Part or its lots gives one, existing or new;
- the identity that gives the Part's MPN names one;
- the makers those identities name agree with each other, and with exactly one manufacturer the batch has read.

Names agree when they are the same, or one only adds trade or legal endings. Otherwise Match SHALL fill none.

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

#### Scenario: Two outputs for one lot

- **GIVEN** a lot for which Research published twice, once with no manufacturer and once with a new one
- **WHEN** Records proposes values for its Part
- **THEN** no manufacturer is filled in, whichever output is read first

#### Scenario: Two lots whose makers differ

- **GIVEN** a Part with two lots, whose merged identities name two manufacturers the batch has read, and no `research/1` that gives one
- **WHEN** Records proposes values for the Part
- **THEN** no manufacturer is filled in, whichever lot comes first
