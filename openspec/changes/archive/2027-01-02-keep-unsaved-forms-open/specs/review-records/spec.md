# Capability delta

## ADDED Requirements

### Requirement: A form stays while it has unsaved work

When the batch no longer has what a Records form edits, the form SHALL stay while it has unsaved work and SHALL go once it has none. A form that stays SHALL save nothing, SHALL say why, and SHALL let the operator discard its work. In a record the batch no longer has, the record's own notice does both.

This is about the forms that edit the batch's own records, and an agent's flags. Questions on a field, and the values to fill or change on an existing Part, have rules of their own. They also keep what is unsaved.

Work the operator can still save in the record's other forms SHALL NOT be affected.

#### Scenario: Another tab chooses an existing Part

- **GIVEN** an unsaved change to a new Part's name
- **WHEN** an existing Part is chosen for it in another tab, and the page reads that
- **THEN** the form stays with the change, disabled, and says the Part is no longer a new one to create
- **AND** the page still warns of unsaved changes until the operator discards it

#### Scenario: The record itself goes

- **GIVEN** unsaved work in one form of a record, and another form with none
- **WHEN** the batch no longer has the record
- **THEN** the first form stays, and the second goes
- **AND** with no unsaved work at all the record goes, and the focus, if it was in it, goes to the list of records

#### Scenario: A question on a field of a record that is gone

- **GIVEN** a record kept for unsaved work in one form, with a question on one of its fields
- **WHEN** nothing is typed in the question
- **THEN** the question stays with the record, and can't be answered from it

#### Scenario: The lot is retired

- **GIVEN** unsaved stock details of a lot
- **WHEN** the lot is retired in another tab, and the page reads that
- **THEN** the details typed are still shown, and can't be saved

#### Scenario: Only an agent's value still uses a company

- **GIVEN** a company chosen to replace another on every Part, and not saved
- **WHEN** the last Part with the other chosen stops using it, and an agent's value still does
- **THEN** the form stays with the choice, and says no Part has the company chosen any more

#### Scenario: Nothing unsaved

- **GIVEN** a form with nothing typed or chosen
- **WHEN** what it edits goes
- **THEN** the form goes too, and the focus, if it was in the form, goes to the record's title, or from an agent's flag to the lot's list of flags

#### Scenario: It can be saved again

- **GIVEN** a form kept for its unsaved work
- **WHEN** the batch has what it edits again
- **THEN** the form carries on with that work
