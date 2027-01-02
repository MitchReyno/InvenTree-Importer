# processing-coordination Specification

## Purpose

Processing coordinates durable jobs, immutable attempts, the start command, the state projection, cancellation and how queued sessions start. These are shared by every session profile (`synthetic-session/1`, `native-agent/3` and `shared-vm-agent/4`). Sessions, lot forming and the stage order are specified by processing-agent-sessions, processing-lot-forming and processing-stage-pipeline.

## Requirements

### Requirement: Processing job and attempt identity

A Processing job SHALL be unique per batch, subject and stage, and every attempt SHALL bind exactly one immutable canonical input with its SHA-256, one command and one profile. Queuing a stage again SHALL end the job's nonterminal work and supersede its open questions, and leave earlier inputs, messages, proposals and answers unchanged. For a lead job, it SHALL supersede the job's nonterminal attempts and create the next numbered attempt at once. A Research or Images job SHALL instead become unclaimed under a new queue generation, naming no current attempt. How a lot group then claims it, seals and numbers the attempt its lots share, and goes on for its other lots when one lot leaves, is specified by "Research and Images sessions serve lot groups" and "Lots leave a group only for these causes" in processing-agent-sessions, and is not restated here.

#### Scenario: Re-queue a stage

- **GIVEN** a batch's Examine lead whose attempt 1 was interrupted with its question still open
- **WHEN** the operator starts the lead fresh
- **THEN** attempt 2 is queued with a new input whose parent is attempt 1's input, attempt 1 and its open question become superseded, and attempt 1's retained messages and proposals stay readable.

#### Scenario: Re-queue a `/7` lot stage

- **GIVEN** a `/7` Research job that is the only lot of its group, waiting for an answer
- **WHEN** the operator starts Research for that lot again and Match allows it
- **THEN** its open question becomes superseded, the job names no current attempt and waits unclaimed under a new queue generation, and no new attempt exists until a lot group claims the job.

#### Scenario: Re-queue one lot of a larger group

- **GIVEN** a `/7` Research group serving two lots
- **WHEN** the operator starts Research again for one of them and Match allows it
- **THEN** that lot leaves the group and waits unclaimed under a new queue generation, and the group's attempt is not superseded and goes on for the other lot.

#### Scenario: Retained authority cannot be rewritten

- **GIVEN** a retained input, message, proposal or answer
- **WHEN** any role attempts to update or delete the row
- **THEN** the database refuses the change.

#### Scenario: Batch job capacity

- **GIVEN** a batch that already has 100 Processing jobs
- **WHEN** a start would create another job
- **THEN** the start fails with `processing_capacity` and nothing is queued.

### Requirement: Processing start command

Starting Processing SHALL require an idempotency key and the expected capture revision, and SHALL refuse an archived batch, a retired lot, or a selection that names no stage the batch's pipeline starts. A start can name Research and Images.

A start SHALL start only Research and Images, and only the lot stages Match allows, in the mode Match's outcome sets, as processing-match specifies. A lot stage Match holds SHALL be skipped, and when no selected lot stage qualifies the start SHALL fail with `match_waiting` (409). The accepted lot stages SHALL wait unclaimed for a lot group, and the receipt SHALL name their jobs with no attempt IDs.

An attempt MUST NOT be sealed unless a private processing-channel secret is configured, and a command that would seal one, such as starting a fresh session for a job, SHALL fail with `processing_channel_unconfigured` (503).

#### Scenario: Channel secret missing

- **GIVEN** no processing-channel secret of at least 32 bytes is configured, and a Research job of a lot Match allows
- **WHEN** the operator starts a fresh session for the job
- **THEN** the request fails with `processing_channel_unconfigured` (503) and nothing is queued, while retained reads and cancellation still work.

#### Scenario: Start several stages

- **GIVEN** a lot whose Match outcome allows Research and Images
- **WHEN** the operator starts Research and Images for it
- **THEN** two jobs wait unclaimed for a lot group, neither depends on the other's attempt, and the receipt names both jobs with no attempt IDs.

#### Scenario: Start under `/7`

- **GIVEN** a batch with one lot whose Match outcome allows Research and Images, and one lot Match holds
- **WHEN** the operator starts Research and Images for both
- **THEN** the first lot's two jobs wait unclaimed for a lot group, the held lot is skipped, and the receipt names the two jobs with no attempt IDs.

#### Scenario: Match holds every selected lot

- **GIVEN** a batch whose selected lots Match all holds
- **WHEN** the operator starts Research for them
- **THEN** the start fails with `match_waiting` (409) and nothing is queued.

#### Scenario: No stage the pipeline starts

- **GIVEN** any batch
- **WHEN** a start names only Inventory
- **THEN** the request is refused, because no pipeline has an Inventory stage, and nothing is queued.

#### Scenario: Removed stage name

- **GIVEN** any batch
- **WHEN** a start names `reading`, `identifying` or `inventory`
- **THEN** the request is refused and nothing is queued.

#### Scenario: Retired lot in the selection

- **GIVEN** a lot that was split or merged before approval
- **WHEN** a start names it, alone or with an active lot
- **THEN** the start fails with `subject_retired` (409) and nothing is queued.

#### Scenario: Replay after a lost response

- **GIVEN** a start already committed with idempotency key K
- **WHEN** the browser resends the same payload with K
- **THEN** the original receipt is returned; resending a changed payload with K fails with `payload_conflict`.

### Requirement: Processing state projection

Job and attempt states SHALL use the vocabulary queued, running, waiting_for_user, waiting_for_login, waiting_for_capacity, ready, failed, cancelled, superseded and interrupted, and every attempt state change SHALL be recorded as a transition. A job's state SHALL follow only its current attempt: settlement of an older attempt MUST NOT change the job's state, and an older attempt MUST NOT become current again because its result arrives last.

#### Scenario: Late result from a replaced attempt

- **GIVEN** a job whose current attempt is attempt 2
- **WHEN** attempt 1 later reports a terminal state
- **THEN** attempt 1's own state is updated, the job keeps attempt 2 as current with its state unchanged, and attempt 1 is never selected again.

### Requirement: Processing cancellation

Cancelling SHALL require an idempotency key, the job's expected revision and its current attempt, and SHALL succeed only for a non-archived batch whose current attempt is queued, running, waiting for the user, login or capacity, or interrupted. It SHALL mark that attempt and job cancelled and supersede the job's other nonterminal attempts and open questions.

#### Scenario: Stale cancellation

- **GIVEN** a job whose revision moved on after the browser loaded it
- **WHEN** the operator cancels with the old revision
- **THEN** the request fails with `stale_attempt` (412) and a refresh recovery, and nothing changes.

#### Scenario: Cancel a finished attempt

- **GIVEN** a job whose current attempt is ready
- **WHEN** the operator cancels it
- **THEN** the request fails with `attempt_terminal`.

### Requirement: Queued sessions start from their own records

Each attempt's command SHALL commit with the domain change that created it, and the queued session SHALL be the only record that a turn is owed. A session worker SHALL look for queued sessions with a current attempt, of its actor, target and context, and of the profiles it runs, in the order they take slots, and SHALL start each through its claim.

#### Scenario: Started once

- **GIVEN** a queued session whose turn this worker has started
- **WHEN** the worker looks again
- **THEN** no second turn starts for it.

#### Scenario: Worker stopped before a start

- **GIVEN** a start that committed while no worker was running
- **WHEN** a worker starts
- **THEN** it starts the session from its row, and the operator does nothing.

#### Scenario: No free slot

- **GIVEN** every slot is held and two sessions are queued
- **WHEN** a slot is released
- **THEN** the session first in the slot order takes it at the worker's next look.

### Requirement: Sessions that can't start hold nothing back

A queued session that can't start MUST NOT keep later sessions from starting. It SHALL be tried again within about a minute, or at once when it is queued again, unless its first turn belongs to another handler version. A session whose turn was put back before it ran SHALL be tried again at once the first time, and after a second time running within about a minute.

#### Scenario: Older sessions that can't start

- **GIVEN** more queued sessions than one look reads, all older than an Examine lead, and none of a profile this worker runs
- **WHEN** the worker looks
- **THEN** the lead starts.

#### Scenario: A session that fails before its turn

- **GIVEN** one free slot, and a queued session whose claim fails each time ahead of one that can start
- **WHEN** the worker looks
- **THEN** the failure is logged, the later session starts, and the first is tried again later.

### Requirement: First turns keep to their handler version

Before a session's first turn, the worker SHALL check the retained command's handler version, attempt, scope and payload digest, and MUST NOT start the turn if any differs. A session that has run SHALL continue under a newer handler.

#### Scenario: Retained command from an older handler

- **GIVEN** a queued attempt that has never run, whose retained command names an earlier handler version
- **WHEN** a newer worker runs
- **THEN** the command is not executed under the newer build, the attempt shows the `worker_version_conflict` blocker, later sessions still start, and an explicit fresh attempt is needed.

#### Scenario: A later turn after an upgrade

- **GIVEN** a session that has run, whose retained command names an earlier handler version
- **WHEN** it is queued again under a newer worker of its profile
- **THEN** its next turn starts.
