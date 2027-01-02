# Capability delta

## Purpose

Defines what an operator can rely on when they change a saved value of a batch while agents and other tabs change the same batch.

## ADDED Requirements

### Requirement: A save never replaces a value the operator wasn't shown

Every save of an edit SHALL name the saved value it replaces. The server SHALL compare it with the value saved at that moment, in the transaction that saves. It SHALL refuse the save, and write nothing, when the saved value is neither the one named nor the one being saved.

#### Scenario: The value changed since

- **GIVEN** a quantity of 10 that the operator is changing to 12
- **WHEN** another tab saves 15 and the operator then saves
- **THEN** the server refuses the save, and 15 stays
- **AND** the page shows 15 and keeps the 12 that was typed

#### Scenario: Something else in the batch changed

- **GIVEN** the same edit
- **WHEN** an agent changes another lot and the operator then saves
- **THEN** 12 is saved without a question

#### Scenario: One of several values changed

- **GIVEN** a form with an edited quantity and an edited location
- **WHEN** only the location changed elsewhere, and the operator saves
- **THEN** neither is saved, and the page asks about the location alone

### Requirement: The operator chooses between their value and a newer one

When a value the operator edited has changed since, the page SHALL show the newer value and offer to keep theirs or use it. Keeping theirs SHALL allow that value to replace only the newer value shown.

#### Scenario: Only a space was typed

- **GIVEN** a field that shows the saved name with a space typed after it
- **WHEN** another tab saves a different name
- **THEN** the page asks at once, and what is typed next can't be saved until the operator answers

#### Scenario: Keep mine

- **GIVEN** a typed 12, and a newer 15 the page has shown
- **WHEN** the operator chooses **Keep mine** and saves
- **THEN** 12 replaces 15

#### Scenario: It changes again

- **GIVEN** the operator chose to keep 12 over 15
- **WHEN** another tab saves 20 before the save arrives
- **THEN** the save is refused, and the page asks again about 20

#### Scenario: Use the saved one

- **WHEN** the operator chooses **Use the saved one**
- **THEN** the field shows 15, and nothing is unsaved there

### Requirement: Unsaved work is kept until it is saved or discarded

An edit SHALL stay until it is saved, until the saved value is the same, or until the operator discards it. A newer batch, a save of something else or the loss of what it edits SHALL NOT drop it.

#### Scenario: Another form is saved

- **GIVEN** typed batch instructions on Processing, not saved
- **WHEN** the operator saves a reading there
- **THEN** the typed instructions are still there

#### Scenario: What it edits goes

- **GIVEN** an unsaved quantity of a lot
- **WHEN** another tab retires the lot
- **THEN** the typed quantity is still shown, can't be saved, and can be discarded

### Requirement: The page knows all its unsaved work

Every value chosen or typed to be saved in the batch, and not saved yet, SHALL count as unsaved, from the moment it differs from the saved one until it no longer does. Leaving SHALL ask exactly when something is unsaved.

#### Scenario: A pick that waits for its button

- **GIVEN** a lot picked to move a region to
- **WHEN** the operator leaves without pressing **Move**
- **THEN** the page asks before it drops the pick

#### Scenario: Another tab saves the same value

- **GIVEN** a typed 12
- **WHEN** another tab saves 12
- **THEN** nothing is unsaved, and leaving asks nothing

### Requirement: Values nobody edited stay current

A value with no unsaved edit SHALL show the newest one the page has read, whatever else is unsaved.

#### Scenario: An edit elsewhere on the page

- **GIVEN** an unsaved answer in one lot
- **WHEN** an agent changes another lot
- **THEN** the other lot shows the change

### Requirement: A save without an answer can be tried again as it was

When a save gets no answer, the page SHALL say that it isn't known whether it was saved, and SHALL offer to send the same request again. It SHALL NOT send a different save of that value until the first is settled.

#### Scenario: The first save had arrived

- **GIVEN** a save whose answer was lost, though the server saved it
- **WHEN** the operator tries again
- **THEN** it counts as saved once, and nothing is unsaved
