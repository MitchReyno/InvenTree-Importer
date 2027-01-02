## MODIFIED Requirements

### Requirement: Shutdown settles in-flight turns

When a session worker is asked to stop, it SHALL stop each in-flight turn and wait a bounded time for the turn to settle before closing its VM bridge, tool server or database connections. A turn whose child's reap is confirmed within that wait SHALL settle through the normal path: its slot released, its capability revoked and its session interrupted. A turn whose reap is not confirmed SHALL keep its slot.

#### Scenario: Reap confirmed during shutdown

- **GIVEN** a running VM tool turn whose guest confirms the worker's removal 12 seconds after the turn is stopped
- **WHEN** the session worker receives SIGTERM
- **THEN** the worker waits for that confirmation before exiting, the slot is free, the session is `interrupted` with an `agent_worker_interrupted` failure, and its capability is revoked

#### Scenario: Reap not confirmed during shutdown

- **GIVEN** a running VM tool turn whose guest never confirms the worker's removal
- **WHEN** the session worker receives SIGTERM
- **THEN** the worker exits after its bounded wait and the slot stays held by that attempt

### Requirement: Waiting does not hold capacity

The number of agent sessions actively running provider turns SHALL be limited by a configurable concurrency limit. The default is 3, and it is set in Agent settings. A session that is waiting for input, paused or finished SHALL NOT count against the limit. Queued or resuming sessions SHALL start in queue order as slots free, except that one that can't start yet SHALL NOT hold back those behind it.

#### Scenario: Fourth session queues

- **GIVEN** a concurrency limit of 3 and three running sessions
- **WHEN** a fourth session becomes ready
- **THEN** it shows as queued, and it starts when one of the three finishes or goes to waiting.

### Requirement: Lot groups are sealed when a session can start and the queue is still

The claim SHALL seal a lot group only when a session queued now could take a concurrency slot: fewer queued sessions that could start are waiting for a slot than slots are free under the session limit. A queued session that can't start, as "Sessions that can't start hold nothing back" in processing-coordination says, SHALL NOT count, while one put back to wait for a free VM connection SHALL. It SHALL also wait until no lot still queued has joined or rejoined the stage's queue in that batch within a quiet period of 20 seconds, unless the claim can fill a group to the stage's cap or the oldest lot it can take has been queued for 60 seconds. A lot the claim cannot take now SHALL NOT end the quiet period, however long it has been queued. Until then the lots SHALL stay queued with no session.

#### Scenario: Lots that become ready seconds apart

- **GIVEN** a Research cap of 5, a concurrency slot to spare and two lots of one batch whose Research is queued 10 seconds apart
- **WHEN** 20 seconds have passed since the second lot was queued
- **THEN** one Research session is claimed and serves both lots, and no session was claimed for the first lot alone.

#### Scenario: No slot to spare

- **GIVEN** every concurrency slot is held or already awaited by a queued session that could start
- **WHEN** lots are queued for Research
- **THEN** they stay queued with no session until a slot is to spare.

#### Scenario: A full group does not wait

- **GIVEN** a Research cap of 2, a concurrency slot to spare and three lots queued for Research within a second
- **WHEN** the claim next runs
- **THEN** one session is claimed with the two oldest lots, and the third waits for the quiet period.

#### Scenario: One lot is queued again and again

- **GIVEN** a Research cap of 5, a concurrency slot to spare, one lot queued for Research and another that is queued again every 10 seconds
- **WHEN** the first lot has been queued for 60 seconds
- **THEN** the next claim seals a session that serves it.

### Requirement: A brief database failure doesn't end a turn or stop the worker

A host inbox read, or a step of the session worker's loop that doesn't handle its own failures, that fails with a database timeout, a lost connection or a conflict SHALL be tried again at its next poll or pass, and SHALL count as failed only once such failures have come five in a row over at least a minute. Any other failure SHALL count at once. A failed step SHALL NOT hold up the pass's other steps. A read tried again SHALL neither lose an item nor give one twice, also when the connection was lost after its commit. Losing the supervisor lock SHALL stop the worker at once. A worker that fails once it is ready SHALL stop with `session_agent_failed`, unless the failure has a code of its own, and never with `session_agent_startup_refused`.

#### Scenario: One slow inbox read

- **GIVEN** a running turn whose inbox read runs past the database's statement timeout
- **WHEN** the next poll reads the inbox
- **THEN** the turn is still running, and is given any item waiting there

#### Scenario: A commit whose answer is lost

- **GIVEN** a running turn whose inbox read commits and then loses its connection before the answer comes
- **WHEN** the next poll reads the inbox
- **THEN** that read's item is still waiting, and the turn is given it once, in its place by the usual order, unless it was acknowledged, withdrawn or held meanwhile

#### Scenario: A worker step times out

- **GIVEN** a session worker with turns running
- **WHEN** a step of its loop can't get a database connection in time
- **THEN** the worker keeps its turns running and tries the step again on its next pass

#### Scenario: Failures last

- **GIVEN** a start or wake step of the worker's loop that has timed out on every pass, at least four times and for over a minute
- **WHEN** it times out again
- **THEN** the worker stops with `session_agent_failed`
