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

A write tool SHALL answer `tool_failed`, marked `rolled_back`, only on affirmative evidence of rollback. When `COMMIT` was sent and PostgreSQL's answer never arrived, it SHALL answer `outcome_uncertain`, advising the caller to read the current state before retrying. When the commit is known to have succeeded and a later step failed, it SHALL report the committed result and name the failed step.

#### Scenario: Commit acknowledgement lost

- **GIVEN** a `propose` whose commit reaches PostgreSQL but whose acknowledgement never reaches the server
- **WHEN** the tool answers
- **THEN** the answer is `outcome_uncertain`, advises reading state before retrying, and does not say that nothing changed

#### Scenario: Commit never reaches PostgreSQL

- **GIVEN** a `record_observation` whose `COMMIT` is lost before PostgreSQL receives it, so the transaction rolls back when the connection closes
- **WHEN** the tool answers
- **THEN** the answer is `outcome_uncertain`, and a later read shows no observation

#### Scenario: Known rollback

- **GIVEN** a `record_observation` whose work fails before `COMMIT`, or whose commit PostgreSQL rejects with a constraint error
- **WHEN** the tool answers
- **THEN** the answer is `tool_failed` with `rolled_back: true` and no observation is recorded

#### Scenario: Commit answered with resolution unknown

- **GIVEN** a `record_observation` whose `COMMIT` is answered with SQLSTATE `08007`, or with a connection-class error
- **WHEN** the tool answers
- **THEN** the answer is `outcome_uncertain`

#### Scenario: A step after the commit fails

- **GIVEN** an `ask` with `preview: true` whose render requests have committed and whose render succeeds, but whose image is then refused as too large, or whose delivery throws
- **WHEN** the tool answers
- **THEN** it reports that the render requests were stored and no question was created, with the original reason (`validation_failed`) or the delivery failure, not a bare refusal; `preview_not_ready` stays its own result

#### Scenario: A step inside the transaction fails

- **GIVEN** a `publish` whose queueing of the lot's successors fails
- **WHEN** the tool answers
- **THEN** the answer is `tool_failed` and no proposal is stored

### Requirement: Only capable sessions receive uncertain outcomes

The tool server SHALL send `outcome_uncertain` and known-commit results only for a turn whose guest advertised `uncertain_outcomes`, or a host-driver turn. Other turns SHALL get `tool_failed` without `rolled_back`, whose message says the outcome is unknown and to read the current state before retrying, not that nothing changed.

#### Scenario: A new server with an old image

- **GIVEN** a guest that does not advertise `uncertain_outcomes`, and a `record_observation` whose commit acknowledgement is lost
- **WHEN** the tool answers
- **THEN** the code is `tool_failed` without `rolled_back`, and the message says the outcome is unknown and to read the current state before retrying

#### Scenario: Server rollback with a marker present

- **GIVEN** a lead holding an unresolved-write marker, and a server rolled back to today's answers
- **WHEN** the lead runs its next turn
- **THEN** it sends nothing for the marked write

### Requirement: The synthetic lead reconciles uncertain writes

The synthetic Examine lead SHALL treat `outcome_uncertain` as unknown, not refused, and SHALL NOT send the write again in any attempt. It SHALL adopt a result only from the one Capture revision command of the marker's attempt that equals its checkpointed request, and otherwise keep the item pending. It SHALL treat `tool_failed` without `rolled_back` as uncertain.

#### Scenario: The synthetic lead reconciles an uncertain write

- **GIVEN** a synthetic Examine lead whose `record_observation` answers `outcome_uncertain`, once where the write committed and once where it did not
- **WHEN** the lead continues
- **THEN** it adopts the observation ID from its attempt's matching Capture revision command in the first case, keeps the item pending in the second, and sends neither again

#### Scenario: Identical requests in one attempt

- **GIVEN** two identical `record_observation` requests in one attempt, both answered `outcome_uncertain`, of which exactly one committed
- **WHEN** the lead reconciles
- **THEN** both stay pending and neither adopts the committed ID

#### Scenario: Items with identical geometry

- **GIVEN** two items with the same region, one recorded and one whose `record_observation` answered `outcome_uncertain`, and separately two identical requests both uncertain
- **WHEN** the lead reconciles
- **THEN** the first case adopts the right ID and the second stays pending

#### Scenario: A legacy answer after a server rollback

- **GIVEN** a lead whose `record_observation` commits and loses its acknowledgement on a server rolled back to answer `tool_failed` without `rolled_back`
- **WHEN** the lead continues
- **THEN** the marker stays and the write is not sent again

#### Scenario: A replacement attempt finds an unresolved write

- **GIVEN** a lead whose `propose_lot` committed only suggested memberships for a new lot and whose acknowledgement was lost, and a replacement attempt that starts from the same checkpoint
- **WHEN** the replacement runs
- **THEN** it finds the unresolved-write marker, sends no `propose_lot`, and no second lot exists

#### Scenario: Lot membership is not a receipt

- **GIVEN** a lead whose `propose_lot` answers `outcome_uncertain` after it committed, once adding to an existing lot with other members and once writing only suggested memberships for a new lot
- **WHEN** the lead continues
- **THEN** the lot stays pending, no second `propose_lot` is sent, no second lot exists, and nothing is checkpointed as unformed

## MODIFIED Requirements

### Requirement: A turn without a free VM connection goes back to the queue

A VM turn whose wait (45 s for a tool worker, 15 s otherwise) ends with no free compatible connection SHALL go back to the queue (slot and capability released, turn not counted, no diagnostic, turn child `none`, at the back) when a compatible connection of its route is busy. Otherwise it SHALL fail with `agent_vm_outdated` if a guest of the route greeted during the wait without meeting a claim requirement, requeue if another route connection is busy, and fail as before if the route had none.

#### Scenario: All of a provider's connections are busy

- **GIVEN** a relay with turn capacity 1 running one Claude tool turn, and a session limit of 2
- **WHEN** a second Claude tool session claims a slot and its wait ends with no free connection
- **THEN** the second session is `queued` again with its turn count unchanged, holds no slot, has no new failure diagnostic, and later runs once a connection is free

#### Scenario: Another route's session is not held back

- **GIVEN** a session limit of 1, an older Claude session requeued because Claude's connections were busy, and a younger queued Codex session
- **WHEN** the slot is free
- **THEN** the Codex session claims it first

#### Scenario: No relay for the route

- **GIVEN** no Claude relay connected to the coordinator
- **WHEN** a Claude tool turn's wait ends
- **THEN** the session fails with `agent_vm_unavailable`, and its summary and recovery name the agent VM connection rather than the session configuration

#### Scenario: Cancelled while waiting

- **GIVEN** a turn waiting for a free connection
- **WHEN** its attempt is cancelled
- **THEN** it settles as cancellation does, sends nothing to any guest and releases its slot

#### Scenario: Supervisor lock lost while waiting

- **GIVEN** a turn waiting for a free connection whose worker has lost its supervisor lock to a replacement
- **WHEN** the wait ends
- **THEN** the requeue's settlement is refused by the fence and changes nothing

#### Scenario: A busy compatible connection beside a fresh older guest

- **GIVEN** a busy connection advertising revision 2, and a revision-1 guest that greets during a revision-2 turn's wait
- **WHEN** the wait ends
- **THEN** the session is `queued` again with its turn count unchanged, not failed with `agent_vm_outdated`

#### Scenario: No relay for the route, whatever the manifest

- **GIVEN** no Claude relay connected, and a tool turn whose manifest needs revision 2
- **WHEN** its wait ends
- **THEN** the session fails with `agent_vm_unavailable`, as before; a subscription turn without tools fails with `agent_login_required`
