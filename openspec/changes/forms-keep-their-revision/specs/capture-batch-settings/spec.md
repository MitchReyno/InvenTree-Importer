# Capability delta

## ADDED Requirements

### Requirement: Custom instructions are saved over the ones shown

Capture's Custom instructions SHALL be read-only until they show the text saved at the revision a save would name, and SHALL say they are updating. The operator's own saves SHALL NOT lock them. Text already typed SHALL be kept, and SHALL be saved over text the operator hasn't seen only when the operator chooses to.

#### Scenario: The batch is read before its instructions

- **GIVEN** Capture is open with nothing unsaved
- **WHEN** another client changes the instructions, and the batch is read before the operator review
- **THEN** the field can't be edited until it shows the new instructions.

#### Scenario: Keeping edits over a newer version

- **GIVEN** a settings save refused because another client changed the instructions
- **WHEN** the operator presses "Keep my edits and save them over the newer version"
- **THEN** the settings are saved, and the field can't be edited until it shows the new instructions.

#### Scenario: Composing text elsewhere

- **GIVEN** the operator is composing text with an input method in another settings field
- **WHEN** newer instructions are read
- **THEN** the field shows them once composing ends, and can't be edited before that.
