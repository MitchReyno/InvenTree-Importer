## ADDED Requirements

### Requirement: A failed VM turn is described by its cause

When a VM guest reports a failed turn (`agent_turn_failed`) with a registered cause, the retained failure SHALL keep the code `agent_turn_failed` and that cause, and SHALL take its category, summary and recovery from the cause, as a host turn failing with that code would. A failed turn that carries a provider error SHALL keep the category of `agent_turn_failed`. A cause the guest reports as untyped (`agent_unknown`) SHALL give the `internal` category.

#### Scenario: Unsupported CLI version in the VM

- **GIVEN** a Claude VM tool turn whose CLI reports a version the app hasn't qualified
- **WHEN** the turn's failure is retained
- **THEN** it is stored as `agent_turn_failed` caused by `agent_version_unqualified`, in the `configuration` category with that category's summary and recovery, as the same failure on a host is

#### Scenario: Provider error in the VM

- **GIVEN** a VM turn whose provider ends the turn with the error kind `overloaded`
- **WHEN** the turn's failure is retained
- **THEN** it is stored as `agent_turn_failed` with the provider error, in the `provider_network` category, as before

#### Scenario: Untyped failure in the guest

- **GIVEN** a VM turn that fails in the guest with an error that has no failure code
- **WHEN** the turn's failure is retained
- **THEN** it is stored as `agent_turn_failed` caused by `agent_unknown`, in the `internal` category, and no exception text is stored

#### Scenario: Admission timeout in the VM

- **GIVEN** a VM turn whose CLI's admission times out
- **WHEN** the turn settles
- **THEN** it goes back to the queue as a startup timeout, and once the retries are spent fails with code `agent_admission_timeout` in the `timeout` category, as before

### Requirement: Failure categories follow where the failure came from

The app's own output limits (`agent_output_capacity`, `agent_frame_capacity`) SHALL be `resources` failures. A CLI that stopped (`agent_process_failed`, `agent_input_closed`) and a failed delivery (`agent_delivery_failed`) SHALL be `interrupted` failures, and `agent_process_failed` SHALL have its own summary naming the CLI stopping. Every other code SHALL keep its category and guidance, and a retained failure SHALL keep its stored category.

#### Scenario: Output over the session's limit

- **GIVEN** a session whose CLI writes a frame larger than the session's frame limit
- **WHEN** the turn's failure is retained
- **THEN** it is stored as `agent_frame_capacity` in the `resources` category, with that category's summary and recovery rather than provider guidance

#### Scenario: The CLI stops unexpectedly

- **GIVEN** a host session whose CLI exits with a non-zero code, not for memory
- **WHEN** the turn settles
- **THEN** the session is `interrupted` as before, and its failure is stored as `agent_process_failed` in the `interrupted` category, with a summary saying the CLI stopped, not about provider availability, and the recovery the next requirement gives an `interrupted` session

#### Scenario: No relay for the route keeps its guidance

- **GIVEN** no Claude relay connected to the coordinator
- **WHEN** a Claude tool turn's wait ends
- **THEN** it fails with `agent_vm_unavailable`, its category is `provider_network` and its summary and recovery name the agent VM connection, as before

#### Scenario: A failure stored before the change

- **GIVEN** an `agent_frame_capacity` failure retained before this change in the `provider_network` category
- **WHEN** the session's failure is read
- **THEN** it is shown with its stored category, summary and recovery

#### Scenario: An older build reads a failure stored after the change

- **GIVEN** a failure retained by this change in a category it moved to
- **WHEN** a build from before this change reads it
- **THEN** the read succeeds, because the category and code are both ones the older build lists

### Requirement: Resume advice is offered only where a session can resume

An `interrupted` failure's recovery SHALL say what continues the session as it is when read, from its state, whether its attempt is still a job's current one, and whether its batch is paused or archived, with no advice conditional on whether it can resume. It SHALL offer a message only where one resumes the session now. Every read that returns the failure, its details included, SHALL give that advice, and the retained diagnostic SHALL keep the recovery its writer stored.

#### Scenario: A host crash can resume

- **GIVEN** a host session whose CLI stops, so the session settles `interrupted`
- **WHEN** its failure is read, as a summary or as its details
- **THEN** its recovery says to send the session a message to continue it, or start a fresh session, while the stored diagnostic keeps the writer's recovery

#### Scenario: The same crash on a VM can't resume

- **GIVEN** a VM turn that fails with `agent_turn_failed` caused by `agent_process_failed`, so the session settles `failed`
- **WHEN** its failure is read
- **THEN** it is in the `interrupted` category, and its recovery says the session can't continue and to start a fresh session

#### Scenario: The advice follows what happens next

- **GIVEN** an `interrupted` failure retained for a session's current turn
- **WHEN** the session is read after a message wakes it, after its unconfirmed turn is confirmed stopped, or after it is cancelled
- **THEN** its recovery says, in turn, that it is queued to continue, that a message continues it, or that it was cancelled and a fresh session runs the step again; while the turn is unconfirmed it says to wait until the process is confirmed stopped

#### Scenario: A paused or archived batch

- **GIVEN** an `interrupted` session in a batch whose agents are paused, or in an archived batch
- **WHEN** its failure is read
- **THEN** its recovery names Resume, and says a message sent meanwhile waits until then, or says to resume the batch first; a message sent while paused leaves the session as it was until Resume

#### Scenario: A replaced session

- **GIVEN** an `interrupted` session that Start fresh has replaced
- **WHEN** its failure is read
- **THEN** its recovery says a newer session took over and this one won't continue, offering neither a message nor Start fresh

### Requirement: The session page says what continues a stopped session

The session page, the drawer, a session job's card, their state pills and an unread answer's note SHALL follow the same rule as the failure's recovery, from the same facts. An `interrupted` session's pill SHALL NOT read Failed, and an interrupted job whose session can't resume SHALL read Failed on every surface that shows its state.

#### Scenario: An interrupted session's page

- **GIVEN** an `interrupted` session in a live batch
- **WHEN** its page or its job's card is shown
- **THEN** it says a message continues the session or a fresh session can replace it, and its message box stays open

#### Scenario: A failed session's page

- **GIVEN** a `failed`, `resume_unavailable` or `waiting_for_login` session
- **WHEN** its page is shown
- **THEN** it says the session needs a fresh one and offers Start a fresh session, without offering a message to continue it

#### Scenario: A paused or archived batch's interrupted session

- **GIVEN** an `interrupted` session in a batch whose agents are paused, or in an archived batch
- **WHEN** its page, its drawer or its job's card is shown, or a message is sent to it
- **THEN** it says a message waits until you press Resume, or to resume the batch, instead of promising that the session resumes

#### Scenario: A replaced session's page

- **GIVEN** a session that Start fresh has replaced, opened from a link pinned to it
- **WHEN** its page or drawer is shown
- **THEN** it says a newer session took over and keeps it as history, with no Start fresh, no advice to send a message and its message box closed

#### Scenario: An interrupted session's pill

- **GIVEN** an `interrupted` session, and another whose interrupted attempt can't resume (`resume_unavailable`)
- **WHEN** its page header, its drawer, its job's card, its lot's cell in the lot table, its step's summary and counts, or a group lot's pill is shown
- **THEN** the first reads Interrupted, or Waiting for you where only the shared state words show, and the second reads Failed, while a group's held or departed lot keeps its own pill

#### Scenario: An answer a stopped session hasn't read

- **GIVEN** an answer the asking session hasn't read
- **WHEN** the session is `interrupted`, `waiting_input` or `finished`, or is `failed`, `resume_unavailable`, `waiting_for_login` or cancelled, or its batch is paused or archived
- **THEN** the answer's note says the session reads it when it resumes, once a fresh session starts (since Start fresh keeps the session's inbox), once you press Resume, or once the batch is resumed

### Requirement: A delivery failure doesn't replace an earlier result

A turn's failure SHALL be the first recorded by the provider's output, the CLI process or the delivery. A failed host inbox read SHALL NOT count after a success. For Claude, a success SHALL NOT end the checks on later output and exit, and a refused write SHALL be `agent_delivery_failed` unless it waits for the CLI's exit, also when it is refused after delivery has stopped. Codex SHALL keep its teardown after a success. Cancellation, deadlines and worker stops SHALL settle as before.

#### Scenario: An inbox read fails during a VM turn

- **GIVEN** a running VM turn whose host inbox read fails
- **WHEN** the turn ends
- **THEN** the turn's connection closes and it settles through the journal probe, as before

#### Scenario: The provider's error comes first

- **GIVEN** a running host session whose turn has read a failed result with a provider error kind from the CLI, and whose inbox read then fails before the turn ends
- **WHEN** the turn settles
- **THEN** its failure is `agent_turn_failed` with that provider error kind, not `agent_delivery_failed`, and the session is `failed`, as before

#### Scenario: The provider's success comes first

- **GIVEN** a running Claude host session whose turn has read a successful result from the CLI, and whose inbox read then fails before the turn ends
- **WHEN** the turn settles
- **THEN** it settles as a successful turn when the CLI's remaining output and exit pass the usual checks, rather than `agent_delivery_failed` and `interrupted` as before, and the operator message the delivery didn't acknowledge stays pending

#### Scenario: A failure after the provider's success

- **GIVEN** a running Claude session whose CLI reports a successful result and then, in a later frame, uses a tool it isn't allowed, with no delivery failure
- **WHEN** the turn settles
- **THEN** its failure is `agent_tool_refused`, as before

#### Scenario: A completion before the turn's start is confirmed

- **GIVEN** a Codex session whose completion notification arrives before the reply to its turn start, and that reply has no turn ID
- **WHEN** the turn settles
- **THEN** its failure is `agent_protocol_invalid`, as before, also when the notification reported a failure

#### Scenario: A Codex write refused after a success

- **GIVEN** a Codex session whose CLI reports a successful result, and whose operator-message write in flight is refused while the turn is being torn down
- **WHEN** the turn settles
- **THEN** it settles as a successful turn, as before

#### Scenario: A Codex inbox read that fails during teardown after a success

- **GIVEN** a Codex host session whose CLI reports a successful result while an inbox read is in flight, and whose child records a failure during teardown before that read fails
- **WHEN** the turn settles
- **THEN** it settles as a successful turn, as before

#### Scenario: A Claude write refused after delivery stopped

- **GIVEN** a Claude session whose write doesn't wait for the CLI's exit, whose CLI reports a successful result, and whose in-flight operator-message write is refused only after delivery has stopped
- **WHEN** the CLI's input closes and the turn settles
- **THEN** its failure is `agent_delivery_failed` rather than `agent_input_closed` as before, and a host session is `interrupted` rather than `failed`, as when the same write is refused before delivery stops; the operator message stays pending

#### Scenario: A refused write the turn reads first

- **GIVEN** a running host session, Claude or Codex, whose operator-message write is refused before the CLI reports a result, and whose turn reads the CLI's closed input before the delivery handles the refused write
- **WHEN** the turn settles
- **THEN** its failure is `agent_delivery_failed` rather than `agent_input_closed` as before, and the session is `interrupted` rather than `failed`, as when the delivery handles the refusal first; the operator message stays pending

#### Scenario: The delivery fails first while a result is buffered

- **GIVEN** a running host session whose inbox read fails while a successful result the CLI has already written is still unread
- **WHEN** the turn is stopped and settles
- **THEN** its failure is `agent_delivery_failed`, and a host session is `interrupted` as before

#### Scenario: A refused write to a CLI killed for memory

- **GIVEN** a Claude VM tool session whose delivery write is refused because the kernel killed the CLI for memory, with no earlier result from the CLI
- **WHEN** the turn settles
- **THEN** it is stored as a failed turn caused by `agent_memory_exhausted`, as before

#### Scenario: An authentication result before a refused write and a memory kill

- **GIVEN** a Claude VM subscription session whose turn has read an authentication error from the CLI, after which a delivery write is refused and the kernel kills the CLI for memory
- **WHEN** the turn settles
- **THEN** it waits for login, as it would without the write

#### Scenario: An earlier child failure

- **GIVEN** a running host session whose CLI exceeds the frame limit before its inbox read fails, including while that delivery's inbox read is in flight and before the turn has read the child's failure
- **WHEN** the turn settles
- **THEN** its failure is `agent_frame_capacity` and the session is `failed`, rather than `agent_delivery_failed` and `interrupted` as before when the inbox read's failure was handled before the turn read the child's

#### Scenario: Cancelled while a delivery fails

- **GIVEN** a running session that is cancelled while its delivery fails
- **WHEN** the turn settles
- **THEN** it settles as a cancelled turn, as before

### Requirement: A turn recovered from the guest's journal keeps its cause

When a VM turn settled from the guest's turn journal failed, and the guest's record of its cause and provider error is present under its final name and valid for that entry when the probe or a re-sent command reads it, the turn SHALL keep them, and SHALL be retained and settled as it would have been from the final report. An entry without such a record SHALL settle from its outcome alone, as before. Raw provider output SHALL NOT be recovered from the journal.

#### Scenario: Final report lost after a failure with a cause

- **GIVEN** a VM turn that failed with cause `agent_frame_capacity`, whose connection drops before the coordinator reads its final report, and whose guest's record of the cause is present and valid when the probe reads the entry
- **WHEN** another paired peer answers the journal probe
- **THEN** the turn is stored as `agent_turn_failed` caused by `agent_frame_capacity`, with that cause's category and guidance

#### Scenario: Final report lost after a provider error

- **GIVEN** a VM turn that failed with the provider error kind `rate_limit`, whose connection drops before its final report, and whose guest's record of it is present and valid when the probe reads the entry
- **WHEN** the journal probe answers
- **THEN** the turn is stored with that provider error kind, as it would have been from the final report

#### Scenario: Final report lost after an admission timeout

- **GIVEN** a VM turn whose admission timed out, whose connection drops before its final report, and whose guest's record of the cause is present and valid when the probe reads the entry
- **WHEN** the journal probe answers
- **THEN** the turn goes back to the queue as a startup timeout, as it would have with the final report

#### Scenario: A guest from before the change

- **GIVEN** a guest that journals only the outcome
- **WHEN** a lost final report is recovered from its journal
- **THEN** the turn is stored as a generic failed turn, as before

#### Scenario: A coordinator from before the change

- **GIVEN** a guest that journals the cause, and a coordinator that reads only the outcome
- **WHEN** a lost final report is recovered
- **THEN** the turn is stored as a generic failed turn and its slot is freed, as before

#### Scenario: A command replayed to a coordinator from before the change

- **GIVEN** a guest that journals the cause, a valid record of an admission timeout beside a complete entry, and a coordinator from before this change that re-sends the same command
- **WHEN** the guest replays the recorded end in its final frame
- **THEN** the frame carries the recorded cause, and the coordinator settles the turn as it would have settled the first report: it goes back to the queue as a startup timeout while its retries remain, and fails with `agent_admission_timeout` once they are spent, not as a generic failed turn as before

#### Scenario: A guest image rolled back

- **GIVEN** a journal entry recorded by a guest with this change, read by a guest from before it
- **WHEN** the coordinator probes it
- **THEN** the older guest answers with the recorded outcome, as it does for its own entries

#### Scenario: No detail recorded

- **GIVEN** a complete journal entry with no recorded cause beside it, such as one a guest from before this change wrote
- **WHEN** the journal probe answers or a command is replayed
- **THEN** the turn settles from its outcome alone, and nothing is logged

#### Scenario: Detail that can't be read

- **GIVEN** a complete journal entry whose recorded cause is present but malformed, oversized, for a different command or not a registered code
- **WHEN** the journal probe answers or a command is replayed
- **THEN** the turn settles from its outcome alone, the dropped detail is logged with a fixed event and reason, and no detail text is logged

#### Scenario: The cause can't be recorded

- **GIVEN** a guest that can't confirm a failed turn's recorded cause on disk (writing, syncing or renaming it fails, including when every byte was written but syncing the file failed), so no record reaches its final name
- **WHEN** the turn's outcome is recorded and later read by the journal probe or a re-sent command
- **THEN** the outcome is still recorded, neither uses the cause, the turn settles from its outcome alone as before, and the guest logs a fixed event with a reason and no detail text

#### Scenario: A confirmed cause whose directory entry can't be confirmed

- **GIVEN** a guest that synced a failed turn's recorded cause and gave it its final name, but whose directory sync failed, so it logged a fixed event with a reason and no detail text and tried to remove the name, best effort
- **WHEN** the turn's outcome is recorded and later read by the journal probe or a re-sent command
- **THEN** both use only what is at the final name when they read: a valid record there, because the removal failed or a crash undid a removal whose directory sync failed, gives the outcome with that cause, since its contents were confirmed; no record there, because the removal took effect or a crash lost the name, gives the outcome alone, as before

#### Scenario: Interrupted while recording

- **GIVEN** a guest that stops after recording a turn's cause but before its outcome
- **WHEN** the journal probe reads the entry
- **THEN** the entry is incomplete and the turn awaits reconciliation, as before

## MODIFIED Requirements

### Requirement: Memory exhaustion is its own failure

When the kernel kills a Claude VM tool worker's CLI for memory, the failed turn SHALL keep `agent_turn_failed` with `agent_memory_exhausted` as its cause, in the `resources` category, with guidance about memory rather than the provider. The worker SHALL recognize it as a `SIGKILL` the app did not send while the container's out-of-memory kill count rose. Other exits SHALL keep their codes.

#### Scenario: The CLI is killed for memory

- **GIVEN** a Claude VM tool session whose worker container reaches its memory limit, and the kernel kills the CLI
- **WHEN** the turn's failure is retained
- **THEN** it is stored as a failed turn caused by `agent_memory_exhausted`, with category `resources`, and its summary and recovery speak of memory rather than provider availability.
- **AND** a coordinator from before this change keeps the memory cause and its category, as today, and still frees its slot.

#### Scenario: The final report is lost

- **GIVEN** a CLI killed for memory whose guest connection drops before its final report, so the coordinator recovers the outcome from the guest's turn journal
- **WHEN** the turn's failure is retained
- **THEN** when the guest's record of the cause is present and valid as the probe reads the entry, it is stored as a failed turn caused by `agent_memory_exhausted`, with category `resources`, as when the final report arrives.
- **AND** with a guest or coordinator that doesn't journal or read the cause, or without a valid record when the probe reads the entry, it is stored as a generic failed turn without the memory cause.

#### Scenario: A write to the dying CLI fails first

- **GIVEN** the app is writing an operator message to the CLI's input when the kernel kills the CLI for memory
- **WHEN** the write fails and the turn's failure is retained
- **THEN** it is stored as a failed turn caused by `agent_memory_exhausted`, not as a delivery or input failure.

#### Scenario: A kill that is not for memory

- **GIVEN** a CLI that ends by `SIGKILL` while the container's out-of-memory kill count is unchanged, or that exits with a non-zero code, or a session on a host with no cgroup count
- **WHEN** the turn fails
- **THEN** the CLI's failure is `agent_process_failed`, and the session adapter and the guest's report map it as before, for example to a failed turn caused by `agent_process_failed`, or to an unavailable resume when a resumed CLI exits before it starts.

#### Scenario: The app stopped the CLI

- **GIVEN** a turn the app cancels or reaps, ending the CLI with `SIGKILL`
- **WHEN** the turn settles
- **THEN** its existing cancellation or failure code is kept.

### Requirement: A turn without a free VM connection goes back to the queue

A VM turn whose wait (45 s for a tool worker, 15 s otherwise) ends with no free connection for its route while one for that route is busy SHALL go back to the queue: slot and capability released, turn not counted, no diagnostic, turn child still `none`, at the back of the queue. A turn whose route had no connection during the wait SHALL fail: a subscription turn without tools with `agent_login_required` as before, and any other turn, a tool turn included, with `agent_vm_unavailable`. A turn whose claimed connection closes before its command is sent SHALL fail with `agent_vm_unavailable`.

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

#### Scenario: No relay for a route without tools or a subscription

- **GIVEN** no relay connected for a synthetic session's route
- **WHEN** its turn's wait ends
- **THEN** the session fails with `agent_vm_unavailable` and its guidance, not as an unclassified failure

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
