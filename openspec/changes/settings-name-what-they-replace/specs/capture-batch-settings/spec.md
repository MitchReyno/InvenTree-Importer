## ADDED Requirements

### Requirement: A settings save replaces only what the operator saw

A save from Batch settings SHALL carry only the settings the operator changed, each with the value it replaces. The server SHALL compare that value with the saved one in the save's own transaction, and SHALL refuse the whole save, naming the settings, when any was changed to something else since. A setting already saved as the new value SHALL NOT count as changed.

#### Scenario: Another client changed a different setting

- **GIVEN** a title edited from "A", and a batch note saved by another client since
- **WHEN** the operator keeps their edits
- **THEN** the title is saved and the other client's note stays

#### Scenario: The value was replaced since

- **GIVEN** a save that changes the title from "A" to "B"
- **WHEN** the saved title is "C"
- **THEN** the server refuses the save and names the title, and nothing is saved

#### Scenario: The value was changed and changed back

- **GIVEN** a save that changes the title from "A" to "B"
- **WHEN** another client has saved "C" and then "A" again since, and the operator keeps their edits
- **THEN** the save is accepted, because it replaces the title the operator saw

#### Scenario: Both clients chose the same value

- **GIVEN** a save that changes the title from "A" to "B"
- **WHEN** the saved title is already "B"
- **THEN** the save is accepted

### Requirement: A setting is compared with all of its details

A supplier or location and the new record it names SHALL be one setting: a save that changes either SHALL name both. The purchase order's choices SHALL be one setting together. A new record that a save stops using SHALL be compared in the same way. A save that edits a new supplier or location SHALL also be refused when the settings wouldn't use it afterwards, even if a Part still does.

#### Scenario: A new supplier edited elsewhere is stopped being used

- **GIVEN** an operator who replaced a new supplier with an existing one, and another client that has changed that new supplier's description since
- **WHEN** the save reaches the server
- **THEN** it is refused, and the other client's description stays

#### Scenario: Another supplier was chosen since

- **GIVEN** a new supplier that a Part also names, edited by the operator, and another supplier chosen for the batch by another client since
- **WHEN** the edit reaches the server
- **THEN** it is refused and neither supplier changes

### Requirement: Custom instructions replace only the text they were typed over

Every save of custom instructions, for the batch or an evidence group, SHALL carry the text it was typed over. The server SHALL refuse it in the save's own transaction when other text has been saved since, and the page SHALL keep what was typed.

#### Scenario: Instructions changed elsewhere

- **GIVEN** instructions typed over "One", and "Two" saved by another client since
- **WHEN** they are saved
- **THEN** the save is refused, "Two" stays saved and the typed text stays on the page

### Requirement: Keep my edits replaces one saved value with one draft

**Keep my edits** SHALL read the saved settings, and the saved instructions when those were changed here, before it sends anything. Settings the operator didn't change SHALL take their saved values. For a setting both clients changed, it SHALL allow exactly the draft shown at the press to replace exactly the value it read. A supplier or location SHALL be kept whole, with every detail of its new record, and a purchase order with all of its choices.

#### Scenario: Untouched settings follow

- **GIVEN** a refused title edit, and a supplier and instructions saved elsewhere since
- **WHEN** the operator keeps their edits
- **THEN** the title is saved over the newer title, and the page shows the newer supplier and instructions

#### Scenario: Supplier and No supplier

- **GIVEN** an operator who chose a supplier, and another client that recorded No supplier
- **WHEN** the operator keeps their edits
- **THEN** their supplier is saved with No supplier off, as one choice

#### Scenario: A logo still uploading

- **GIVEN** a refused save, and a logo for a new supplier that is still uploading
- **WHEN** the operator looks for a way on
- **THEN** **Keep my edits** isn't available and the page says it waits for the logo, and it is available once the logo has joined the supplier or failed

#### Scenario: Another logo saved while one uploads

- **GIVEN** a logo uploading for a new supplier, and a different logo saved for that supplier by another client since
- **WHEN** the upload finishes and the supplier is saved
- **THEN** the save is refused, and the other client's logo stays until the operator keeps their own

### Requirement: Keep my edits says what it would replace

Before **Keep my edits** can be pressed over another client's supplier, location or purchase order, the page SHALL name each detail it would replace, or say that it can't tell yet. When the press finds a detail the page didn't name, it SHALL save nothing and name that too.

#### Scenario: Each client has its own supplier

- **GIVEN** a refused supplier, and another supplier saved by another client since
- **WHEN** the page asks the operator what to do
- **THEN** it names both suppliers, and the form still shows what the operator typed

#### Scenario: What was saved since isn't known yet

- **GIVEN** a refused supplier, and a batch the page hasn't read again since, which shows no newer supplier
- **WHEN** the page asks the operator what to do
- **THEN** it says that it can't tell yet what would be replaced

#### Scenario: A kept supplier edited again

- **GIVEN** an operator who kept their supplier over another client's, and edited it again before it was saved
- **WHEN** that save is refused, with nothing newer saved since
- **THEN** the page names the other client's supplier and details again before **Keep my edits** can replace them

#### Scenario: Something newer was saved before the press

- **GIVEN** a page that names another client's description, which that client has changed again since
- **WHEN** the operator keeps their edits
- **THEN** nothing is saved, and the page names the newer description
- **AND** keeping them again saves the operator's supplier

#### Scenario: One new supplier edited by both clients

- **GIVEN** a new supplier whose description the operator changed, and whose logo another client changed
- **WHEN** the save is refused
- **THEN** the page names the description and the logo that would be replaced
- **AND** **Keep my edits** saves the operator's whole supplier, and leaves every other setting as the other client saved it

#### Scenario: One purchase order changed by both clients

- **GIVEN** a purchase order whose Receiving the operator changed, and whose Lots without a number another client changed
- **WHEN** the save is refused
- **THEN** the page names the other client's Lots without a number that would be replaced
- **AND** **Keep my edits** saves the operator's whole purchase order

### Requirement: A supplier's logo upload doesn't depend on other saves

Uploading a logo for a new supplier SHALL NOT be refused because the batch's settings were saved before it. A settings change after the upload SHALL be saved without a conflict when no other client has saved.

#### Scenario: A logo after the supplier is saved

- **GIVEN** a new supplier that has been saved
- **WHEN** the operator chooses a logo for it, then changes the title
- **THEN** both are saved

#### Scenario: Other photos added first

- **GIVEN** a logo upload refused because another client added a photo to the batch
- **WHEN** the refusal arrives
- **THEN** the page sends the logo again by itself, at most three times in all, and asks for nothing

### Requirement: A logo upload never blocks saving for good

An upload without an answer SHALL end at a time limit. The operator SHALL then be able to retry the same upload or drop the logo. Dropping it SHALL leave every other unsaved edit as it is, and SHALL let saving and **Keep my edits** go on.

#### Scenario: A stuck upload during a conflict

- **GIVEN** a refused title edit, and a logo upload that reached its time limit
- **WHEN** the operator drops the logo
- **THEN** **Keep my edits** is available, and keeps the title they typed

#### Scenario: Retrying an upload that did arrive

- **GIVEN** a logo upload whose answer was lost after the server stored it
- **WHEN** the operator retries it
- **THEN** the supplier gets that logo, and the image is stored once

### Requirement: A kept draft's permission ends with that draft

The permission that **Keep my edits** gives SHALL end when the draft changes, is put back, or is refused because a newer value was saved. A draft put back SHALL show the saved value instead. A draft changed while Keep is reading SHALL leave the conflict for another choice.

#### Scenario: A newer value after Keep

- **GIVEN** a kept title that replaces "C"
- **WHEN** another client saves "D" before it arrives
- **THEN** it is refused, "D" stays saved, and the operator is asked again

#### Scenario: Put back while Keep is reading

- **GIVEN** an operator who pressed Keep and then put the title back before its read answered
- **WHEN** the read answers
- **THEN** no title is sent, and the page shows the saved one
