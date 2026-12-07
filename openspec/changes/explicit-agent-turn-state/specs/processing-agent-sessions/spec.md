## ADDED Requirements

### Requirement: An in-turn message the exiting CLI refuses keeps the turn's output

When a Claude session's CLI refuses an operator message written during a turn, the turn SHALL keep reading the CLI's output and SHALL end as it would have without the write. The refused write SHALL NOT acknowledge the message. If the CLI hasn't exited within a bounded wait, the turn SHALL fail as a delivery failure, as before. Normal settlement still decides the stored state: an earlier failure wins, and a cancelled, superseded or replaced attempt is stored as cancelled.

#### Scenario: The CLI finishes as a message is written

- **GIVEN** a running Claude session whose CLI has written a successful result and exits normally while the app is writing an operator message to it
- **AND** the turn had no earlier failure, and its attempt is not cancelled, superseded or replaced before settlement
- **WHEN** the write is refused and the turn settles
- **THEN** the turn ends successfully, not as a delivery failure, no failure is retained, the refused write doesn't acknowledge the message, and the session settles as any successful turn does: if the attempt is still live and the message is still deliverable at settlement, it is stored as queued for another turn to deliver it.

#### Scenario: The agent read the message itself

- **GIVEN** the same turn, but the agent had already acknowledged the message by returning its inbox cursor or token, not merely by fetching it
- **AND** the attempt is still live, with no pending input, no open question and no continuation owed at settlement
- **WHEN** the write is refused and the turn settles
- **THEN** the turn ends successfully and the session is stored as finished, not queued.

#### Scenario: Output completed before a memory kill names another failure

- **GIVEN** a Claude VM tool session on a subscription route whose CLI writes an authentication error and is then killed for memory while the app is writing an operator message to it
- **AND** the turn had no failure before that error, and its attempt is not cancelled, superseded or replaced before settlement
- **WHEN** the write is refused and the turn settles
- **THEN** the session waits for a login, as it would with no write in flight, and the refused write doesn't acknowledge the message.

#### Scenario: The CLI fails as a message is written

- **GIVEN** a running Claude session with no earlier terminal error and no cancellation, whose CLI exits with a non-zero code, not for memory, while the app is writing an operator message to it
- **WHEN** the write is refused and the turn settles
- **THEN** the turn keeps the state and cause a process failure has on its route with no write in flight (on a host session, interrupted with `agent_process_failed`; on a VM session, a failed turn caused by `agent_process_failed`), and the refused write doesn't acknowledge the message.

#### Scenario: The CLI stays running after refusing input

- **GIVEN** a running Claude session whose CLI closes its input but doesn't exit, with no earlier failure and no cancellation before the wait passes
- **WHEN** an operator message write is refused and the bounded wait passes
- **THEN** the turn ends as a delivery failure, with the state and cause that has today on its route, and the refused write doesn't acknowledge the message.

#### Scenario: The attempt is cancelled after a refused write

- **GIVEN** a running Claude session whose operator message write was refused as its CLI exited, whatever the CLI wrote
- **WHEN** the operator cancels the attempt, or it is superseded or replaced, before the turn settles
- **THEN** the session is stored as cancelled, no failure from the CLI's output or exit replaces that, and the refused write doesn't acknowledge the message.

#### Scenario: An opening write is refused

- **GIVEN** a Claude session whose CLI closes its input before the opening or admission text is written
- **WHEN** that write is refused
- **THEN** the turn ends as it does today, without waiting for the CLI to exit.

## MODIFIED Requirements

### Requirement: Memory exhaustion is its own failure

When the kernel kills a Claude VM tool worker's CLI for memory, the failed turn SHALL keep `agent_turn_failed` with `agent_memory_exhausted` as its cause, in the `resources` category, with guidance about memory rather than the provider, unless an earlier failure came first: one the turn already had, such as a frame or output limit, or one named by output the CLI completed before the kill. An attempt cancelled, superseded or replaced before settlement SHALL be stored as cancelled. The worker SHALL recognize it as a `SIGKILL` the app did not send while the container's out-of-memory kill count rose. Other exits SHALL keep their codes.

#### Scenario: The CLI is killed for memory

- **GIVEN** a Claude VM tool session whose worker container reaches its memory limit, and the kernel kills the CLI
- **AND** the turn had no earlier failure, none is named by output the CLI completed before the kill, and the attempt is not cancelled, superseded or replaced before settlement
- **WHEN** the turn's failure is retained
- **THEN** it is stored as a failed turn caused by `agent_memory_exhausted`, with category `resources`, and its summary and recovery speak of memory rather than provider availability.
- **AND** a coordinator built before memory-exhaustion support, which doesn't recognize `agent_memory_exhausted` as a cause, stores it as a generic failed turn and still frees its slot.

#### Scenario: The final report is lost

- **GIVEN** a CLI killed for memory whose guest connection drops before its final report, so the coordinator recovers the outcome from the guest's turn journal
- **AND** the attempt is not cancelled, superseded or replaced before settlement
- **WHEN** the turn's failure is retained
- **THEN** it is stored as a generic failed turn without the memory cause.

#### Scenario: A write to the dying CLI fails first

- **GIVEN** the app is writing an operator message to the CLI's input when the kernel kills the CLI for memory
- **AND** the turn had no earlier failure, and the attempt is not cancelled, superseded or replaced before settlement
- **WHEN** the write fails and the turn's failure is retained
- **THEN** the turn first reads the output the CLI completed before the kill, and is stored as a failed turn caused by `agent_memory_exhausted`, not as a delivery or input failure, unless that output names another failure, as it would with no write in flight.

#### Scenario: A kill that is not for memory

- **GIVEN** a CLI that ends by `SIGKILL` while the container's out-of-memory kill count is unchanged, or that exits with a non-zero code, or a session on a host with no cgroup count, with no earlier failure
- **WHEN** the turn fails
- **THEN** the CLI's failure is `agent_process_failed`, and the session adapter and the guest's report map it as before, for example to a failed turn caused by `agent_process_failed`, or to an unavailable resume when a resumed CLI exits before it starts.

#### Scenario: The app stopped the CLI

- **GIVEN** a turn the app cancels or reaps, ending the CLI with `SIGKILL`
- **WHEN** the turn settles
- **THEN** its existing cancellation or failure code is kept.
