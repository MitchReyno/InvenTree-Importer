## ADDED Requirements

### Requirement: An outdated agent VM is its own failure

A VM turn refused because its route's guests cannot read its manifest SHALL fail with the code `agent_vm_outdated`, category `configuration`. Its summary SHALL say that the provider's agent VM needs an update, and its recovery SHALL say to refresh the runner image and run the step again. The session worker SHALL log the route, the manifest revision the turn needed and the revision the guest advertised, without any manifest content.

#### Scenario: Operator sees why the turn didn't run

- **GIVEN** a Claude turn refused before dispatch because the guest advertises manifest revision 1 and the manifest needs 2
- **WHEN** the operator opens the session in Processing
- **THEN** the failure reads that Claude's agent VM needs an update, with the configuration category and the refresh guidance, with debug mode on its details show `agent_vm_outdated`, and the worker's log names both revisions

#### Scenario: Run again after the refresh

- **GIVEN** a session that failed with `agent_vm_outdated`
- **WHEN** the runner image is refreshed and the operator runs the step again
- **THEN** a guest that advertises the needed revision serves the new attempt

### Requirement: Write tools report what is known about their outcome

A write tool SHALL answer `tool_failed` only when its transaction is known to have rolled back. When `COMMIT` was sent and PostgreSQL's answer never arrived, it SHALL answer `outcome_uncertain`, advising the caller to read the current state before retrying. When the commit is known to have succeeded and a later step failed, it SHALL report the committed result and name the failed step.

#### Scenario: Commit acknowledgement lost

- **GIVEN** a `propose` whose commit reaches PostgreSQL but whose acknowledgement never reaches the server
- **WHEN** the tool answers
- **THEN** the answer is `outcome_uncertain`, advises reading state before retrying, and does not say that nothing changed

#### Scenario: Commit never reaches PostgreSQL

- **GIVEN** a `record_observation` whose `COMMIT` is lost before PostgreSQL receives it, so the transaction rolls back when the connection closes
- **WHEN** the tool answers
- **THEN** the answer is `outcome_uncertain`, and a later read shows no observation

#### Scenario: Known rollback

- **GIVEN** a `record_observation` whose work fails before `COMMIT`, or whose `COMMIT` PostgreSQL answers with an error
- **WHEN** the tool answers
- **THEN** the answer is `tool_failed` and no observation is recorded

#### Scenario: A step after the commit fails

- **GIVEN** an `ask` with previews whose question has committed and whose preview rendering then fails
- **WHEN** the tool answers
- **THEN** it reports the stored question's ID and that its previews are unavailable, not `tool_failed`

### Requirement: The synthetic lead reconciles uncertain writes

The synthetic Examine lead SHALL treat `outcome_uncertain` as unknown, not refused: it SHALL read the batch again and adopt what it finds, or leave the item for a later turn.

#### Scenario: The synthetic lead reconciles an uncertain write

- **GIVEN** a synthetic Examine lead whose `record_observation` or `propose_lot` answers `outcome_uncertain`, once where the write committed and once where it did not
- **WHEN** the lead continues
- **THEN** it reads the batch again and adopts the observation or lot it finds as its own, or leaves the item for a later turn when it finds none; it never marks the observation unrecorded or the lot unformed because of the uncertainty, and the batch ends with one observation or lot either way
