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

The app's own output limits (`agent_output_capacity`, `agent_frame_capacity`) SHALL be `resources` failures. A CLI that stopped (`agent_process_failed`, `agent_input_closed`) and a failed delivery (`agent_delivery_failed`) SHALL be `interrupted` failures, and `agent_process_failed` SHALL have its own summary and recovery naming the CLI stopping. Every other code SHALL keep its category and guidance, and a retained failure SHALL keep its stored category.

#### Scenario: Output over the session's limit

- **GIVEN** a session whose CLI writes a frame larger than the session's frame limit
- **WHEN** the turn's failure is retained
- **THEN** it is stored as `agent_frame_capacity` in the `resources` category, with that category's summary and recovery rather than provider guidance

#### Scenario: The CLI stops unexpectedly

- **GIVEN** a host session whose CLI exits with a non-zero code, not for memory
- **WHEN** the turn settles
- **THEN** the session is `interrupted` as before, and its failure is stored as `agent_process_failed` in the `interrupted` category, with a summary saying the CLI stopped and a recovery about resuming or running the step again, not about provider availability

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

Guidance that mentions resuming SHALL make it conditional on the session being resumable, because a VM failure settles `failed`, which can't resume. This applies to the recovery the `interrupted` category shares, so its other codes get the conditional wording too.

#### Scenario: Resume advice on a session that can't resume

- **GIVEN** a VM turn that fails with `agent_turn_failed` caused by `agent_input_closed`, so the session settles `failed`
- **WHEN** its failure is retained
- **THEN** it is in the `interrupted` category, and its recovery offers resuming only if the session can be resumed, otherwise starting fresh

#### Scenario: The shared interrupted guidance

- **GIVEN** a worker interruption (`agent_worker_interrupted`), a cancellation (`agent_cancelled`) or a pending reap (`agent_reap_pending`), which keep the `interrupted` category
- **WHEN** the failure is retained
- **THEN** its recovery is the category's conditional wording, which changed with this requirement: wait until the process is confirmed stopped, then resume the session if it can be resumed, or start a fresh one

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

When a VM turn settled from the guest's turn journal failed, and the guest's record of its cause and provider error is usable for that entry when the probe or a re-sent command reads it, the turn SHALL keep each field of the record the reader accepts, and SHALL settle as it would have from the final report. Otherwise it SHALL settle from its outcome alone, as before. Raw provider output SHALL NOT be recovered from the journal.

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
- **THEN** the turn settles from its recorded outcome alone, as before: an `agent_turn_failed` outcome is stored as a generic failed turn, and any other outcome keeps its own result

#### Scenario: A coordinator from before the change

- **GIVEN** a guest that journals the cause, and a coordinator that reads only the outcome
- **WHEN** a lost final report is recovered
- **THEN** the turn settles from its recorded outcome alone and its slot is freed, as before: an `agent_turn_failed` outcome is stored as a generic failed turn

#### Scenario: A command replayed to a coordinator from before the change

- **GIVEN** a guest that journals the cause, a valid record of an admission timeout beside a complete entry, and a coordinator from before this change that re-sends the same command
- **WHEN** the guest replays the recorded end in its final frame
- **THEN** the frame carries the recorded cause, and the coordinator settles the turn as it would have settled the first report: it goes back to the queue as a startup timeout while its retries remain, and fails with `agent_admission_timeout` once they are spent, not as a generic failed turn as before

#### Scenario: A guest image rolled back

- **GIVEN** a journal entry recorded by a guest with this change, read by a guest from before it
- **WHEN** the coordinator probes it
- **THEN** the older guest answers with the recorded outcome, as it does for its own entries

#### Scenario: No record

- **GIVEN** a complete journal entry with no record at its final name, such as one a guest from before this change wrote, one whose record wasn't published, or one read before its guest published the record
- **WHEN** the journal probe answers or a command is replayed
- **THEN** the turn settles from its outcome alone, and nothing is logged

#### Scenario: A record that can't be used

- **GIVEN** a complete journal entry whose record is malformed, oversized, for a different command, or can't be read or closed
- **WHEN** the journal probe answers or a command is replayed
- **THEN** the turn settles from its outcome alone, the dropped record is logged with a fixed event and reason, and no record text is logged

#### Scenario: A field the reader rejects beside one it accepts

- **GIVEN** a complete journal entry whose record holds a valid provider error and a cause that isn't a registered code
- **WHEN** the journal probe answers or a command is replayed
- **THEN** the turn keeps the provider error and settles as it would from a final report with that provider error alone, and the dropped cause is logged with a fixed event and reason, without its value

#### Scenario: A record with only a provider error

- **GIVEN** a complete journal entry whose record holds a valid provider error and no cause
- **WHEN** the journal probe answers or a command is replayed
- **THEN** the turn keeps the provider error, and nothing is logged

#### Scenario: The cause can't be recorded

- **GIVEN** a guest that can't confirm a failed turn's recorded cause on disk (writing, syncing or renaming it fails, including when every byte was written but syncing the file failed), so no record reaches its final name
- **WHEN** the turn's outcome is recorded and later read by the journal probe or a re-sent command
- **THEN** the outcome is still recorded, neither uses the cause, the turn settles from its outcome alone as before, and the guest logs a fixed event with a reason and no detail text

#### Scenario: A confirmed cause whose directory entry can't be confirmed

- **GIVEN** a guest that synced a failed turn's recorded cause and gave it its final name, but whose directory sync failed, so it logged a fixed event with a reason and no detail text and tried to remove the name, best effort
- **WHEN** the turn's outcome is recorded and later read by the journal probe or a re-sent command
- **THEN** both use only what is at the final name when they read: a valid record there, because the removal failed or a crash undid a removal whose directory sync failed, gives the outcome with that cause, since its contents were confirmed; no record there, because the removal took effect or a crash lost the name, gives the outcome alone, as before

### Requirement: The journal keeps a turn's outcome first

The guest SHALL complete a turn's journal entry with its outcome before it writes the turn's record, so losing the guest while it writes the record loses only the record. A probe that finds the entry still being completed for the same command SHALL wait for it, within the probe's existing time budget, without running the turn.

#### Scenario: Interrupted before the outcome

- **GIVEN** a guest that stops after the turn ends but before its outcome line is written
- **WHEN** the journal probe reads the entry and it stays incomplete until the probe's wait ends
- **THEN** the turn awaits reconciliation, as before

#### Scenario: Torn down before the record is renamed

- **GIVEN** a guest that has written a failed turn's outcome line and is removed before it renames its record to the final name, as a relay removes a tool supervisor whose connection closed
- **WHEN** the journal probe or a re-sent command reads the entry
- **THEN** the turn settles from its outcome alone, with its slot freed, rather than awaiting reconciliation

#### Scenario: Torn down after the record is renamed

- **GIVEN** a guest that has written a failed turn's outcome line, synced its record and renamed it to the final name, and is removed before its directory sync
- **WHEN** the journal probe or a re-sent command reads the entry while the record is still at the final name
- **THEN** the turn keeps the record's cause and provider error, since the record's bytes were synced before the rename

#### Scenario: A probe while the guest completes the entry

- **GIVEN** a guest still completing a turn's entry for the probed command when the probe arrives
- **WHEN** the guest completes the entry within the probe's wait
- **THEN** the probe answers with the completed entry, and an entry for a different command is refused at once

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
- **THEN** when the guest's record of the cause is present and usable as the probe reads the entry, it is stored as a failed turn caused by `agent_memory_exhausted`, with category `resources`, as when the final report arrives.
- **AND** with a guest or coordinator that doesn't journal or read the cause, or without a usable record when the probe reads the entry (including when the relay removed the guest while it wrote the record), it is stored as a generic failed turn without the memory cause.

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
