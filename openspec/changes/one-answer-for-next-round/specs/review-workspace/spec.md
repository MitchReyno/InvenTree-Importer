# Capability delta

## ADDED Requirements

### Requirement: Lots says what would stop a lot

Lots SHALL show, for each lot no round has, everything known that would stop preparing it, including a missing image or datasheet choice and what Match still needs. Each SHALL link to where it is settled. Marking a lot reviewed SHALL be refused only for what "Preparation warning and blocking-issue gate" names. A lot SHALL be shown as waiting only while the app is at work on what it needs. The lot SHALL then say that it is reviewed and what it still needs.

#### Scenario: Datasheet found but not chosen

- **GIVEN** a new Part whose datasheet Research found, and no file chosen for it
- **WHEN** the operator opens the lot in Lots
- **THEN** it says that a datasheet has to be chosen or declined, in the words preparing would use, and links to where that is done.

#### Scenario: Photo still being made ready

- **GIVEN** a lot whose photo was just uploaded and isn't ready yet
- **WHEN** the operator opens it in Lots
- **THEN** it says it is waiting for the photo, isn't in the Blocking group, and Mark reviewed is disabled until the photo is ready.

#### Scenario: File that can't be read

- **GIVEN** a lot with a linked PDF that is encrypted, so the app can't read it
- **WHEN** the operator opens the lot in Lots
- **THEN** it is in the Blocking group, and says to remove or replace the file.

#### Scenario: Order without a supplier

- **GIVEN** a batch that asks for a purchase order and has no supplier, and a lot that is otherwise complete
- **WHEN** the operator marks the lot reviewed
- **THEN** it is marked, no lot counts as ready to add, and the page says once that the order needs a supplier.

#### Scenario: Lot left out

- **GIVEN** an excluded lot
- **WHEN** the operator opens Lots and Batches
- **THEN** it is shown as excluded, and counts as neither blocked nor ready.

#### Scenario: Reviewed first

- **GIVEN** that lot, otherwise complete
- **WHEN** the operator marks it reviewed
- **THEN** it is marked, says it still needs the datasheet choice, and isn't counted as ready to add.

### Requirement: Lots says which round has a lot

A lot that a round has SHALL say so by the round's number, with a link to it when the operator may open that round. It SHALL NOT be shown as a problem to fix, or tell the operator to inspect anything, unless that round needs them. A lot that waits because another round isn't settled SHALL name that round the same way.

#### Scenario: Approved lot

- **GIVEN** a lot that round 2 added
- **WHEN** the operator opens it in Lots
- **THEN** it says it was added in round 2, with a link, and shows no blocking problem.

#### Scenario: Round of another operator

- **GIVEN** a lot in a round that the operator may not open
- **WHEN** the operator opens the lot
- **THEN** it says a round has the lot, with no link or run id.

## MODIFIED Requirements

### Requirement: Lot details

The Workspace SHALL have three panes: a lot list grouped by state, the lot's evidence, and details. Details SHALL show the record chain, problems, values with source chips, the lot's agent line, Exclude, and Mark reviewed, which is disabled with a stated reason while blocking problems with the lot's own facts, or warnings nobody has dismissed, remain, while its photos or files are still being made ready, or while it is excluded, a round has it or its source's last round isn't settled. What "Lots says what would stop a lot" allows a lot to be reviewed without SHALL be listed with the problems and SHALL NOT disable it.

#### Scenario: Blocked lot

- **GIVEN** a lot with two blocking problems
- **WHEN** it is selected
- **THEN** Mark reviewed is disabled with “Fix 2 blocking problems first”, and each problem shows its fix actions.

#### Scenario: Lot details with the agent line

- **GIVEN** a lot that a Research session is working on
- **WHEN** it is selected
- **THEN** details show “Research ·” with the session's latest status line and state, and a link to Research in Processing; a lot no session works on shows no agent line.

#### Scenario: Only the image is missing

- **GIVEN** a lot whose only problem is that no stock image is chosen
- **WHEN** it is selected
- **THEN** the problem shows its fix action, the lot is in the Blocking group, and Mark reviewed can be used.
