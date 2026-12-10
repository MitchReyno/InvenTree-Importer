# Capability delta

## ADDED Requirements

### Requirement: Confirm Examine's answers before approval

Preparing a selection SHALL list each lot whose Match answer Examine gave provisionally, with Change and Confirm, and a Confirm all for the selection. Approval SHALL be refused while any selected lot has an unconfirmed provisional answer. After confirmation, the check before approval SHALL search again against the confirmed answer as it does for the operator's own answers.

#### Scenario: Approval waits for confirmation

- **GIVEN** a prepared selection with three provisional answers from Examine
- **WHEN** the operator approves before confirming them
- **THEN** approval is refused, naming the three lots, and nothing is sent to InvenTree

#### Scenario: Confirm all

- **GIVEN** the same selection
- **WHEN** the operator selects Confirm all and approves
- **THEN** the answers are recorded as confirmed by the operator, the check before approval searches again, and approval proceeds

#### Scenario: Changing an answer from Review

- **GIVEN** a provisional New stock of RES-0144 in the confirm list
- **WHEN** the operator selects Change and answers It's a new Part
- **THEN** the lot leaves the confirm list and its preparation is stale until its new work finishes
