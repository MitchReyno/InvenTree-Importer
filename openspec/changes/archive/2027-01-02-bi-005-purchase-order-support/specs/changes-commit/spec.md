# Capability delta

## ADDED Requirements

### Requirement: The order in What will change

What will change SHALL show the order with its supplier, number and date, each line with its lot, quantity, pack and price, each lot with no line and why, whether lots are received or linked, and whether the round finishes the order. An order made earlier SHALL be shown as Exists.

#### Scenario: New order

- **GIVEN** a preparation with a new order and three lines
- **WHEN** By type shows
- **THEN** the purchase order group has one new order and the order lines group three new lines, all counted in the approve button's total

#### Scenario: Second round

- **GIVEN** a preparation that adds to PO-0012
- **WHEN** By type shows
- **THEN** PO-0012 is shown as Exists, with only the new lines counted

### Requirement: The order in Added

Added SHALL show each order step with its result, the order's number as a link to InvenTree, and its status as last read with the time. An unknown order, line or receive SHALL offer only the recovery that its step allows, in words that say what the choice does.

#### Scenario: Lost receive

- **GIVEN** a receive whose reply was lost, and a check that found nothing
- **WHEN** Added shows it
- **THEN** it offers to receive again, and says that InvenTree won't take it twice

#### Scenario: Left open

- **GIVEN** a finished round that didn't finish the order, and no round has read the order since
- **WHEN** Added shows it
- **THEN** it says that the order was still open when last read, and links to it

#### Scenario: Finished by a later round

- **GIVEN** a round that left the order open, and a later round that completed it
- **WHEN** Added shows both
- **THEN** only the later round says how the order stands now

## MODIFIED Requirements

### Requirement: Provenance files in Changes

Ready to add SHALL say in one line how many records can get a provenance file, and what a file holds and leaves out. Added SHALL show each round's files as one line apart from its lots' steps, with how many are attached, why any isn't, and one action that tries them all again. An import archive SHALL have a line of its own, before approval with a choice to leave it out, and afterwards with its result and the files it left out. Files SHALL NOT count as uncertain, refused or needing attention, or change what the round says.

#### Scenario: Two files not attached

- **GIVEN** a complete round of ten lots with 38 of its 40 provenance files attached
- **WHEN** Added renders
- **THEN** the round reads as complete with ten stock items added, and one line says 38 of 40 files are attached and offers to try again.

#### Scenario: Before approval

- **GIVEN** a preparation of ten lots with new Parts
- **WHEN** Ready to add renders
- **THEN** one line says it also attaches provenance files, no lot's steps list one, and opening it says that the photos aren't in them, and that notes and markings are only where a value or a name repeats them.

#### Scenario: Archive too large

- **GIVEN** a round whose archive left out one file of 6 MiB
- **WHEN** Added renders
- **THEN** the archive's line says it is attached and names the file it left out.

### Requirement: By type view

“What will change” SHALL offer a By type view of the preparation, grouped as stock items, Parts, categories, companies, manufacturer parts, supplier parts, parameters, images and attachments, purchase order, order lines, and changes to existing records, each with counts and a New, Update or Exists state per row.

#### Scenario: Counts match the preparation

- **GIVEN** a preparation creating 15 records and updating 1
- **WHEN** By type renders
- **THEN** the group counts total 15 new and 1 update, matching the approve button's summary.
