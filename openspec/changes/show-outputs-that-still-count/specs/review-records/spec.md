## ADDED Requirements

### Requirement: An accepted value keeps the output it came from

A Part's value, its name included, and a lot's packaging, date code, condition and tags SHALL be credited, field by field, to an output that gives that value: one that still counts, or else one shown as stale. It SHALL read as the operator's only when no shown output gives it. A stale output SHALL credit values already accepted and SHALL NOT offer any.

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

A parameter value the operator confirmed from Research SHALL be planned only while the lot's newest Research output is current and gives that value. Otherwise it SHALL wait for the operator again.

#### Scenario: Research gives another value

- **GIVEN** a parameter the operator confirmed at 16 MHz from Research
- **WHEN** Research publishes again for the lot with 20 MHz
- **THEN** the plan fills neither until the operator confirms one.

### Requirement: An agent value without a level is provisional

A part number or manufacturer an agent gave SHALL be provisional when the level it was given at can't be found, whatever the batch's settings, and SHALL NOT enter a plan until the operator confirms it. A value the operator confirmed or entered SHALL stay accepted.

#### Scenario: The level can't be found

- **GIVEN** a part number Match merged from an agent's amendment that Processing does not show
- **WHEN** the lot is prepared
- **THEN** the part number is provisional and the plan leaves it out until the operator confirms it.
