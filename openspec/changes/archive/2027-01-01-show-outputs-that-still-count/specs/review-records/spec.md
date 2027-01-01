## ADDED Requirements

### Requirement: An accepted value keeps the output it came from

A Part's value, its name included, and a lot's packaging, date code, condition and tags SHALL be credited, field by field, to an output that gives that value: one that still counts, or else one shown as stale. It SHALL read as the operator's only when no shown output gives it. A stale output SHALL credit values already accepted and SHALL NOT offer any, nor an alternative it listed. A value the operator picks from an output's alternatives is their own.

#### Scenario: Accepted before a restart

- **GIVEN** a Part name the operator accepted from Research, whose lot is then started fresh
- **WHEN** the operator opens the Part in Review › Records before the new session publishes
- **THEN** the name is still credited to Research, with its level.

#### Scenario: Accepted, then stale

- **GIVEN** a Part name the operator accepted from Research, whose output then goes stale
- **WHEN** the operator opens the Part
- **THEN** the name is still credited to Research, and the output offers no value.

#### Scenario: An accepted identity goes stale

- **GIVEN** an MPN and manufacturer the operator accepted from Examine's identity, which then goes stale
- **WHEN** the operator opens the Part
- **THEN** both are still credited to Examine, with their level, and neither is offered.

#### Scenario: A newer output disagrees

- **GIVEN** an accepted name, and a newer session's Research output giving a different one
- **WHEN** the operator opens the Part
- **THEN** the earlier output is no longer shown, so the accepted name reads as the operator's.

### Requirement: A confirmed fill follows the newest output

A parameter value the operator confirmed from Research SHALL be planned only while the lot's newest Research output isn't stale and gives that value. Otherwise it SHALL wait, until the operator confirms a value or the newest output gives it again. The latter SHALL be enough only while nothing that the output they confirmed it from relies on has changed.

#### Scenario: Research gives another value

- **GIVEN** a parameter the operator confirmed at 16 MHz from Research
- **WHEN** Research publishes again for the lot with 20 MHz
- **THEN** the plan fills neither while that output is the newest, unless the operator confirms one.

#### Scenario: Research gives the confirmed value again

- **GIVEN** that lot, where nothing the first 16 MHz output relies on has changed
- **WHEN** Research publishes once more, with 16 MHz
- **THEN** the plan fills 16 MHz, which the operator confirmed, without asking again.

### Requirement: An agent value without a level is provisional

A part number or manufacturer an agent gave SHALL be provisional when the level it was given at can't be found, whatever the batch's settings, and SHALL NOT enter a plan until the operator confirms it. A value the operator confirmed or entered SHALL stay accepted.

#### Scenario: The level can't be found

- **GIVEN** a part number Match merged from an agent's amendment that Processing does not show
- **WHEN** the lot is prepared
- **THEN** the part number is provisional and the plan leaves it out until the operator confirms it.

## MODIFIED Requirements

### Requirement: Match fills a maker only by its name, and only when no catalogue proposal gives one

Records SHALL fill a Part's manufacturer from its lots' merged identities only when all of these hold:

- no `research/1` proposal about the Part or its lots that still counts gives one, existing or new;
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

- **GIVEN** a lot for which Research published twice, first with no manufacturer and then with a new one
- **WHEN** Records proposes values for its Part
- **THEN** no manufacturer is filled in
- **AND** had it given the new one first and none since, one could be, because only its newest output counts

#### Scenario: Two lots whose makers differ

- **GIVEN** a Part with two lots, whose merged identities name two manufacturers the batch has read, and no `research/1` that gives one
- **WHEN** Records proposes values for the Part
- **THEN** no manufacturer is filled in, whichever lot comes first
