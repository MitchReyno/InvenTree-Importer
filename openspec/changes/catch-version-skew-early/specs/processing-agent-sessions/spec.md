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

- **GIVEN** an `ask` with `preview: true` whose render requests have committed and whose image delivery then fails
- **WHEN** the tool answers
- **THEN** it reports that the render requests were stored, that no question was created and that the images could not be delivered, not `tool_failed`

#### Scenario: A step inside the transaction fails

- **GIVEN** a `publish` whose queueing of the lot's successors fails
- **WHEN** the tool answers
- **THEN** the answer is `tool_failed` and no proposal is stored

### Requirement: The synthetic lead reconciles uncertain writes

The synthetic Examine lead SHALL treat `outcome_uncertain` as unknown, not refused, and SHALL NOT send the write again in any attempt. It SHALL adopt a result only from durable evidence tied to the attempted write, such as an observation stored by its own attempt for that region, and otherwise keep the item pending.

#### Scenario: The synthetic lead reconciles an uncertain write

- **GIVEN** a synthetic Examine lead whose `record_observation` answers `outcome_uncertain`, once where the write committed and once where it did not
- **WHEN** the lead continues
- **THEN** it adopts the observation its own attempt stored for that region in the first case, keeps the item pending in the second, and sends neither again

#### Scenario: A replacement attempt finds an unresolved write

- **GIVEN** a lead whose `propose_lot` committed only suggested memberships for a new lot and whose acknowledgement was lost, and a replacement attempt that starts from the same checkpoint
- **WHEN** the replacement runs
- **THEN** it finds the unresolved-write marker, sends no `propose_lot`, and no second lot exists

#### Scenario: Lot membership is not a receipt

- **GIVEN** a lead whose `propose_lot` answers `outcome_uncertain` after it committed, once adding to an existing lot with other members and once writing only suggested memberships for a new lot
- **WHEN** the lead continues
- **THEN** the lot stays pending, no second `propose_lot` is sent, no second lot exists, and nothing is checkpointed as unformed
