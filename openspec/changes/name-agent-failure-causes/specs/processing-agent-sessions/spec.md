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

### Requirement: The server works out how each session continues

The server alone SHALL work out how a session continues, from the runner's own gates (inbox, delivery, wake sweep and claim) with pause, archive and Start fresh's eligibility. The Processing, session list and history reads SHALL carry it as `continuation` only at read level 1. Failure reads SHALL keep their shape and render `recovery` from it.

#### Scenario: A host crash is stored as the writer recorded it

- **GIVEN** a host session whose CLI stops, so the runner settles it `interrupted`
- **WHEN** its failure is recorded
- **THEN** the retained diagnostic keeps the category `interrupted` and the recovery its writer stored, whatever the session does next

#### Scenario: A read projects the crash's advice from the continuation

- **GIVEN** that failure, on a session still current, in a live batch
- **WHEN** its failure is read, as a summary or as its details
- **THEN** the session's continuation is `message`, and the failure's recovery says to send the session a message to continue it, while the retained diagnostic is unchanged

#### Scenario: The same crash on a VM can't resume

- **GIVEN** a VM turn that fails with `agent_turn_failed` caused by `agent_process_failed`, so the session settles `failed`
- **WHEN** its failure is read
- **THEN** it is in the `interrupted` category, its continuation is `fresh` with `failed` as what stopped it, and its recovery says the session can't continue and to start a fresh session

#### Scenario: The continuation follows what happens next

- **GIVEN** an `interrupted` session whose failure is retained
- **WHEN** it is read after a message wakes it, after its turn starts running, after its cancellation commits but before the worker settles its row, or after Start fresh replaces it
- **THEN** its continuation is, in turn, `queued`, `running` (its recovery says to wait until the process is confirmed stopped), `fresh` with `cancelled` as what stopped it, and `replaced`, offering neither a message nor Start fresh

#### Scenario: Pause and archive come first, in order

- **GIVEN** an `interrupted` session in a batch whose agents are paused, in an archived batch, or both
- **WHEN** it is read
- **THEN** its continuation is still `message`, preceded by resuming the batch's agents, pressing Resume archived batch, or both in that order; once the inbox holds a message for it, the continuation is `queued` with the same steps, since the wake sweep continues it when they are cleared; a stopped session in an archived batch needs only Resume archived batch before Start fresh

#### Scenario: A lot back in the queue

- **GIVEN** a session whose job went back to the queue, so no attempt holds it
- **WHEN** its history is read
- **THEN** its continuation is `history`: nothing sent to it is read, and the lot's next session takes it up

#### Scenario: A group lot Match holds, or one that has left

- **GIVEN** a lot group's session waiting for a message, one of whose lots Match holds or has left
- **WHEN** that lot's view of the session is read
- **THEN** its continuation names the lot's standing and a lot still in the session to message instead, or, when no lot can take a message, the action `none`, with any batch step first, until Match clears one

#### Scenario: A message the inbox takes but no turn reads yet

- **GIVEN** an idle session whose lot's identity a Capture edit broke after it ran, or whose claim Match or Inventory would hold back
- **WHEN** it is read
- **THEN** its continuation is `message` with what it waits for: the message is queued, and no turn reads it until that gate clears

#### Scenario: A queued turn the claim parks

- **GIVEN** a queued lot group whose every lot Match holds, or an idle session the wake sweep queues with no new message
- **WHEN** it is read
- **THEN** its continuation is `queued`, waiting for Match and naming the lot's standing in the first case

#### Scenario: A fresh session refused for another reason

- **GIVEN** an idle session cancelled in an archived batch before the worker settles its row
- **WHEN** it is read
- **THEN** its continuation is `fresh` after Resume archived batch, with the refusal the replacement route gives once the batch is unarchived; the route refuses the archive first

### Requirement: Every surface renders the session's continuation

Every surface that says how a session continues SHALL render only the continuation of its latest read, never working it out from other facts. A send SHALL confirm only that the message is queued. State pills MAY classify the session's state but SHALL NOT contradict the continuation.

#### Scenario: Reads agree

- **GIVEN** a session shown by the Processing read, the Agents list and the history read, pinned or not
- **WHEN** each is read for the same job and attempt
- **THEN** each carries the same continuation

#### Scenario: A build that doesn't read continuations

- **GIVEN** an open tab on a build from before continuations, whose schemas refuse unknown fields
- **WHEN** it reads Processing, the Agents list or a history without declaring read level 1
- **THEN** each read leaves `continuation` out everywhere and is otherwise the same, so the tab's validation accepts it; a newer tab on an older server gives no continuation advice on the session page or in the drawer, no send reason, and an unread answer's note says only that it hasn't been read

#### Scenario: A pill kept as history

- **GIVEN** a session whose continuation is `replaced`, or `history` for an attempt that isn't superseded, or a group lot Match holds
- **WHEN** its header or the lot's pill is shown
- **THEN** it reads Replaced, Ended, or Waiting on Match

#### Scenario: An interrupted session's page

- **GIVEN** an `interrupted` session whose continuation is `message`
- **WHEN** its page, drawer or card is shown
- **THEN** it says to send the session a message to continue it, offers Start a fresh session, and its message box stays open

#### Scenario: A stopped session's page

- **GIVEN** a session whose continuation is `fresh`
- **WHEN** its page is shown
- **THEN** it says what stopped it and to start a fresh session, after any step the continuation lists, and offers Start a fresh session

#### Scenario: Pause or Resume lands after a send

- **GIVEN** a message sent to an interrupted session, confirmed as queued
- **WHEN** a pause lands and then Resume, or Resume and then a pause
- **THEN** the confirmation still says only that it is queued, and the advice above the message box follows the latest read each time

#### Scenario: A pinned session that was replaced

- **GIVEN** a session that Start fresh has replaced, opened from a link pinned to it
- **WHEN** its page or drawer is shown
- **THEN** it renders the pinned attempt's continuation, `replaced`: its header reads Replaced, it offers no Start fresh and no advice to send a message, and its message box is closed

#### Scenario: An answer a stopped session hasn't read

- **GIVEN** an answer the asking session hasn't read
- **WHEN** its job's continuation is `running`, `message` or `queued`, `fresh`, has steps first, names a held or departed lot, or is `replaced` or `history`
- **THEN** the answer's note says, in turn, that the session is reading it, reads it when it resumes, reads it once a fresh session starts (since Start fresh keeps the inbox) or which refusal stops one, reads it once you take those steps and once Match clears the lot or the gate it waits for clears, not while the lot is out, or reads it in the lot's next session; without a continuation, only that it hasn't been read

#### Scenario: A group lot's pill

- **GIVEN** a lot group whose lot Match holds
- **WHEN** the lot's pill is shown from the Processing read and from the session reads
- **THEN** both read Waiting on Match, and the lot's card says to send the message from a lot still in the session

#### Scenario: Every lot of a group held

- **GIVEN** a lot group whose every lot Match holds
- **WHEN** a lot's page or drawer is shown
- **THEN** its message box says only that the session isn't reading this lot's messages, and its advice says no lot can take a message until Match clears one, naming no lot to send from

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

When a VM turn settled from the guest's turn journal failed, and the guest's record of its cause and provider error is usable for that entry when the probe or a re-sent command reads it within its read budget, the turn SHALL keep each field of the record the reader accepts, and SHALL settle as it would have from the final report. Otherwise it SHALL settle from its outcome alone, as before. Raw provider output SHALL NOT be recovered from the journal.

#### Scenario: Final report lost after a failure with a cause

- **GIVEN** a VM turn that failed with cause `agent_frame_capacity`, whose connection drops before the coordinator reads its final report, whose guest's record of the cause is present and valid when the probe reads the entry, and whose coordinator sent its time left with room for the read
- **WHEN** another paired peer answers the journal probe and its record read fits that budget
- **THEN** the turn is stored as `agent_turn_failed` caused by `agent_frame_capacity`, with that cause's category and guidance

#### Scenario: Final report lost after a provider error

- **GIVEN** a VM turn that failed with the provider error kind `rate_limit`, whose connection drops before its final report, whose guest's record of it is present and valid when the probe reads the entry, and whose coordinator sent its time left with room for the read
- **WHEN** the journal probe answers and its record read fits that budget
- **THEN** the turn is stored with that provider error kind, as it would have been from the final report

#### Scenario: Final report lost after an admission timeout

- **GIVEN** a VM turn whose admission timed out, whose connection drops before its final report, whose guest's record of the cause is present and valid when the probe reads the entry, and whose coordinator sent its time left with room for the read
- **WHEN** the journal probe answers and its record read fits that budget
- **THEN** the turn goes back to the queue as a startup timeout, as it would have with the final report

#### Scenario: A guest from before the change

- **GIVEN** a guest that journals only the outcome
- **WHEN** a lost final report is recovered from its journal
- **THEN** the turn settles from its recorded outcome alone, as before: an `agent_turn_failed` outcome is stored as a generic failed turn, and any other outcome keeps its own result

#### Scenario: A coordinator from before the change

- **GIVEN** a guest that journals the cause, and a coordinator that reads only the outcome
- **WHEN** a lost final report is recovered
- **THEN** the turn settles from its recorded outcome alone and its slot is freed, as before: an `agent_turn_failed` outcome is stored as a generic failed turn

#### Scenario: A command replayed by a coordinator from before the change

- **GIVEN** a guest that journals the cause, a valid record of an admission timeout beside a complete entry, and a coordinator from before this change that re-sends the same command without the time it has left
- **WHEN** the guest replays the recorded end in its final frame
- **THEN** the guest doesn't read the record, the frame carries the recorded outcome alone, and the turn settles as before, as a generic failed turn

#### Scenario: A command replayed by a coordinator that sends its time left

- **GIVEN** a guest that journals the cause, a valid record of an admission timeout beside a complete entry, and a coordinator that re-sends the same command with the time its turn has left
- **WHEN** the guest replays the recorded end in its final frame, and the record's read fits that time
- **THEN** the frame carries the recorded cause, and the coordinator settles the turn as it would have settled the first report: it goes back to the queue as a startup timeout while its retries remain, and fails with `agent_admission_timeout` once they are spent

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
- **WHEN** the journal probe answers or a command is replayed, with time to read the record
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

The guest SHALL complete a turn's journal entry with its outcome before writing the turn's record, so losing the guest during the record loses only the record. Record I/O SHALL be bounded on both sides: it never drops or changes the outcome, and adds no wait inside the reserve kept for the report and trailer. A probe that finds the entry still being completed for the same command SHALL wait for it within its time budget, without running the turn.

#### Scenario: Interrupted before the outcome

- **GIVEN** a guest that stops after the turn ends but before its outcome line is written
- **WHEN** the journal probe reads the entry and it stays incomplete until the probe's wait ends
- **THEN** the turn awaits reconciliation, as before

#### Scenario: Torn down before the record is renamed

- **GIVEN** a guest that has written a failed turn's outcome line and is removed before it renames its record to the final name, as the turn keeper removes a tool supervisor after the relay asks it to stop the run
- **WHEN** the journal probe or a re-sent command reads the entry
- **THEN** the turn settles from its outcome alone, with its slot freed, rather than awaiting reconciliation

#### Scenario: Torn down after the record is renamed

- **GIVEN** a guest that has written a failed turn's outcome line, synced its record and renamed it to the final name, and is removed before its directory sync while the VM keeps running
- **WHEN** the journal probe or a re-sent command reads the entry, with time to read the record
- **THEN** the turn keeps the record's cause and provider error, since the record's bytes were synced before the rename; after a VM crash that lost the unsynced name, it settles from its outcome alone

#### Scenario: A record that publishes in time

- **GIVEN** a guest whose failed turn's outcome line is synced and whose record publishes within the write budget
- **WHEN** the guest reports the turn and is then removed, as the turn keeper removes a tool supervisor after the coordinator closes the connection
- **THEN** the record is already at its final name, and a later probe or re-sent command with time to read it recovers its fields

#### Scenario: A record that publishes slowly

- **GIVEN** a guest whose failed turn's record hasn't published when the write budget ends
- **WHEN** the guest reports the turn
- **THEN** it sends its final frame and, when the turn negotiated one, its raw-output trailer without waiting further, with the outcome line intact; a removal after the report may lose the record, and a later recovery then settles from the outcome alone

#### Scenario: A failure close to the host's deadline

- **GIVEN** a failed turn whose outcome line is synced with less time left before the host's turn deadline, or the capture cutoff, than the report needs
- **WHEN** the guest reports the turn
- **THEN** it adds no wait for the record and sends its final frame and trailer at once

#### Scenario: A late replacement peer

- **GIVEN** a probe whose host has less time left than the answer needs, counting the earlier of the probe's deadline and the turn's own, or a coordinator that sends no deadline
- **WHEN** the guest finds the entry complete
- **THEN** it answers from the recorded outcome at once, without reading the record

#### Scenario: A record read slowly

- **GIVEN** a complete failed entry whose record can't be read within the read budget, or a probe whose wait has ended
- **WHEN** the probe or a re-sent command reads the entry
- **THEN** it answers from the recorded outcome alone, and the record is logged as dropped for being late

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
