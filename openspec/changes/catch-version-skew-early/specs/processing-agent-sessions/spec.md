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

### Requirement: Agent writes can be retried with an operation ID

`record_observation`, `propose`, `propose_images` and `ask` SHALL accept an optional `operation_id` UUID. The server SHALL keep each accepted operation, scoped to the session's lineage, with its tool, a digest of its arguments without the ID, and its result, in the same transaction as its effect. A call that repeats an ID with the same tool and arguments SHALL return the first call's result marked as replayed, and change nothing. A call without an ID SHALL behave as before.

#### Scenario: Retry after a lost acknowledgement

- **GIVEN** a lead session whose `record_observation` with operation ID X committed but whose acknowledgement was lost
- **WHEN** the session calls `record_observation` again with X and the same arguments
- **THEN** it receives the first call's result, with the same observation ID, marked as replayed, and the batch holds one observation, not two

#### Scenario: Retry from a later attempt of the same lineage

- **GIVEN** a synthetic lead whose turn failed after an accepted `record_observation` with operation ID X that its checkpoint did not record as confirmed
- **WHEN** the replacement attempt of the same lineage calls it again with X
- **THEN** it receives the first call's result and records no second observation

### Requirement: A reused operation ID must match its operation

A call that repeats an operation ID with another tool or other arguments SHALL be refused with `operation_conflict` and change nothing. A refused call SHALL record no operation, so the same ID can be used again once the cause is fixed.

#### Scenario: Same ID, different arguments

- **GIVEN** an accepted `propose` with operation ID X
- **WHEN** the session calls `propose` with X and a different proposal, or `ask` with X
- **THEN** the call is refused with `operation_conflict` and no proposal or question is added

#### Scenario: A refused call keeps its ID usable

- **GIVEN** a `propose` with operation ID X refused as `stale`
- **WHEN** the session corrects the proposal and calls `propose` again with X
- **THEN** the corrected call is processed as a new operation

### Requirement: A lost commit acknowledgement is reported as uncertain

When a write tool's transaction has done its work and its commit then fails or goes unacknowledged, the tool SHALL answer `outcome_uncertain`, saying that the change may have been made and that a call with the same operation ID will report what happened. It SHALL NOT answer that nothing changed. A failure before the work finished SHALL still answer `tool_failed`.

#### Scenario: Commit acknowledgement lost

- **GIVEN** a `propose` whose commit reaches PostgreSQL but whose acknowledgement never reaches the server
- **WHEN** the tool answers
- **THEN** the answer is `outcome_uncertain`, not `tool_failed`, and its message does not say that nothing changed

#### Scenario: Failure before the commit

- **GIVEN** a `record_observation` whose database connection fails before its work finishes
- **WHEN** the tool answers
- **THEN** the answer is `tool_failed` and no observation or operation is recorded
