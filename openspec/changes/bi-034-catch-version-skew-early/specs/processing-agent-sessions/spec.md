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

A tool that writes a durable effect SHALL answer `tool_failed`, marked `rolled_back`, only on affirmative evidence of rollback. Otherwise, once `COMMIT` was sent, it SHALL answer `outcome_uncertain`, saying the outcome is unknown and to read the current state before retrying. This applies to every session. When the commit is known to have succeeded and a later step failed, it SHALL report the committed result and name the failed step.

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

#### Scenario: A read tool's retained view

- **GIVEN** a `fetch_evidence` photo-view receipt, or a brief read's retained view, whose `COMMIT` loses its acknowledgement
- **WHEN** the tool answers
- **THEN** it answers `outcome_uncertain`, or the read's result with an `incomplete` note, never that nothing changed

#### Scenario: A brief read whose retained view is uncertain

- **GIVEN** a multi-page brief read whose retained-view `COMMIT` is dropped before PostgreSQL receives it
- **WHEN** the tool answers
- **THEN** it returns the page with no continuation token and an `incomplete` note telling the agent to restart the read

#### Scenario: Synthetic readers and an incomplete brief

- **GIVEN** the synthetic lead or the synthetic turn reading a brief whose page comes back `incomplete` with no continuation token
- **WHEN** it reads the page
- **THEN** it discards the partial view and restarts the read within its retry bound, or stops without acting, and never treats the page as the end of the brief

#### Scenario: A step after the commit fails

- **GIVEN** an `ask` with `preview: true` whose render requests have committed and whose render succeeds, but whose image is then refused as too large, or whose delivery throws
- **WHEN** the tool answers
- **THEN** it reports that the render requests were stored and no question was created, with the original reason (`validation_failed`) or the delivery failure, not a bare refusal

#### Scenario: The photo is removed after a ready render was read

- **GIVEN** an `ask` with `preview: true` whose render requests have committed and whose ready render was read, and Review removing the photo before delivery is rechecked
- **WHEN** the tool answers through the host MCP response
- **THEN** it returns the original refusal with the committed render requests, and no question was created

#### Scenario: A preview not ready or expired

- **GIVEN** an `ask` with `preview: true` whose render requests have committed, and whose render is still pending at the wait's end or was expired by the sweep
- **WHEN** the tool answers
- **THEN** it answers `preview_not_ready` with its message, and also reports that the render requests were stored and no question was created

#### Scenario: A step inside the transaction fails

- **GIVEN** a `publish` whose queueing of the lot's successors fails
- **WHEN** the tool answers
- **THEN** the answer is `tool_failed` and no proposal is stored

### Requirement: Outcome reports reach the agent through the host response

The outcome a tool reports SHALL be carried in the host MCP response, including a successful preview's committed render requests and that no question was created. A guest built with this change SHALL pass it through a staging failure, without the images, with an `incomplete` note and releasing nothing. While the paired channel is live, a lost host reply SHALL reach the agent as `outcome_uncertain`. Once the channel is gone, no reply is promised.

#### Scenario: Guest staging fails after the host answered

- **GIVEN** an `ask` with `preview: true` whose host response reports the stored render requests, and a guest whose image staging then fails
- **WHEN** the agent receives the answer
- **THEN** it receives the stored render requests and that no question was created, without the images, with an `incomplete` note

#### Scenario: The host reply never arrives

- **GIVEN** a tool call forwarded on a live paired channel, whose host fetch or reply body fails at the coordinator
- **WHEN** the agent receives the answer, on the plain route or through the isolated tool worker
- **THEN** it is `outcome_uncertain`, not a bare HTTP error or a closed connection

#### Scenario: The paired channel is gone

- **GIVEN** a tool call whose paired channel closes before any reply
- **WHEN** the turn ends
- **THEN** today's interruption handling applies, and no tool reply is promised

### Requirement: The synthetic lead does not resend an uncertain write

A synthetic Examine lead built with this change SHALL NOT send again a `record_observation`, `propose_lot` or lot `propose` answered `outcome_uncertain`, in a later turn or attempt that reuses its saved checkpoint; it SHALL treat the item as final. Older images and a lost checkpoint can still resend, until operation IDs.

#### Scenario: Uncertain observation and lot

- **GIVEN** a synthetic Examine lead whose `record_observation`, and separately whose `propose_lot`, answers `outcome_uncertain`
- **WHEN** later turns and a replacement attempt run from the saved checkpoint
- **THEN** neither call is sent again

#### Scenario: Uncertain publication of a lot formed this turn

- **GIVEN** a lead whose identity `propose` for a lot formed this turn answers `outcome_uncertain`
- **WHEN** a replacement attempt runs from the saved checkpoint
- **THEN** the lot is not published again

### Requirement: A `/6` proposal with a superseded source is stored stale

A `/6` session's `publish` SHALL decide, under the Capture lock and before any publication effect, whether any `/7` source check fails. If one does, it SHALL store the proposal stale with reason `source_superseded`, except a lead identity on a moved observation set, which keeps `lot_regrouped`, and send the usual revision notice; it SHALL run no publication effect for it.

#### Scenario: Each superseded source

- **GIVEN** a `/6` proposal resting, in turn, on a relied-on proposal no longer current, an observation not active at the cited revision, a replaced note, and a retired lot
- **WHEN** the session publishes it
- **THEN** each is stored stale with `source_superseded` and the session receives a revision notice

#### Scenario: A lot session on a moved observation set

- **GIVEN** a `/6` lot session's proposal citing its lot's observation set at a version that has since moved
- **WHEN** the session publishes it
- **THEN** it is stored stale with `source_superseded`, the session receives a revision notice, and no publication effect runs

#### Scenario: A lead identity on a moved observation set

- **GIVEN** a `/6` lead identity proposal whose lot's observation set moved since the cited version
- **WHEN** the session publishes it
- **THEN** it is stored stale with `lot_regrouped`, as today, and no publication effect runs

#### Scenario: No downstream effect

- **GIVEN** a `/6` lead identity proposal whose observation set is current but which cites a replaced note
- **WHEN** it is published through `propose`
- **THEN** it is stored stale, no successor is queued or revised, and Review does not show it as current

#### Scenario: The lead's estimate after Remove and Undo

- **GIVEN** a synthetic lead that published a `/6` identity, and Review removing a cited photo and Undo restoring it before the lead's estimate
- **WHEN** the lead publishes its estimate
- **THEN** the estimate cites the identity and is stored stale

#### Scenario: A current `/6` proposal

- **GIVEN** a `/6` proposal whose sources all pass
- **WHEN** the session publishes it
- **THEN** it is published and its effects run as today

## MODIFIED Requirements

### Requirement: A turn without a free VM connection goes back to the queue

A VM turn whose wait (45 s for a tool worker, 15 s otherwise) ends with no free compatible connection SHALL go back to the queue (slot and capability released, turn not counted, no diagnostic, turn child `none`, at the back) when a compatible connection of its route is busy, or idle for another waiter it was started for. Otherwise it SHALL fail with `agent_vm_outdated` if a guest of the route greeted during the wait with a lower manifest revision, requeue if another route connection is busy, and if the route had none, fail with `agent_login_required` for a subscription turn without tools and `agent_vm_unavailable` for any other. A turn whose claimed connection closes before its command is sent SHALL fail with `agent_vm_unavailable`.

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

#### Scenario: The connection closes before the command is sent

- **GIVEN** a turn that has claimed a guest connection and recorded its command
- **WHEN** the connection closes before the command is sent to the guest
- **THEN** the session fails with `agent_vm_unavailable`, not as an unclassified failure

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
