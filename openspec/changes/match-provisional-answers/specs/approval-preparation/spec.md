# Capability delta

## ADDED Requirements

### Requirement: Examine's answers are listed in Review › Ready

Review › Ready SHALL list each selected lot whose current Match answer Examine gave provisionally and the operator hasn't confirmed, read live rather than from the preparation, with Change and Confirm, and a Confirm all for the selection. The list SHALL be a notice and SHALL NOT block preparation.

#### Scenario: Preparation with answers to confirm

- **GIVEN** a selection where Examine answered three lots provisionally
- **WHEN** the operator prepares it
- **THEN** preparation succeeds, and Review › Ready shows "3 answers from Examine to confirm" with Change, Confirm and Confirm all

### Requirement: Confirm Examine's answers before approval

Approval SHALL be refused while any selected lot has an unconfirmed provisional answer, naming every such lot. Confirming SHALL NOT change the lot's outcome revision, so a still-current preparation SHALL stay valid after Confirm. A Confirm whose lot's answer or outcome revision changed since the list was shown SHALL be refused, and Confirm all SHALL confirm all its lots or none.

#### Scenario: Approval waits for confirmation

- **GIVEN** a prepared selection with three provisional answers from Examine
- **WHEN** the operator approves before confirming them
- **THEN** approval is refused, naming the three lots, and nothing is sent to InvenTree

#### Scenario: Confirm all

- **GIVEN** the same selection
- **WHEN** the operator selects Confirm all and approves
- **THEN** each confirmation is recorded with the operator's identity, the notice clears, and approval proceeds on the same preparation

#### Scenario: Changing an answer from Review

- **GIVEN** a provisional New stock of RES-0144 in the confirm list
- **WHEN** the operator selects Change and answers It's a new Part
- **THEN** the lot leaves the confirm list and its preparation is stale until its new work finishes

#### Scenario: Confirm after a Change elsewhere

- **GIVEN** a confirm list showing packet B's provisional answer
- **WHEN** packet B's answer is changed in Processing › Match, and the operator then selects Confirm all in the old list
- **THEN** Confirm all is refused naming packet B, and no lot is confirmed
