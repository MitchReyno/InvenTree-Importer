# processing-coordination Specification

## Purpose

Processing coordinates durable jobs, immutable attempts, the start command, the state projection, cancellation and durable command dispatch. These are shared by every session profile (`synthetic-session/1`, `native-agent/2`, `shared-vm-agent/1` and `shared-vm-agent/4`). Sessions, lot forming and the stage order are specified by processing-agent-sessions, processing-lot-forming and processing-stage-pipeline.

## Requirements

### Requirement: Processing job and attempt identity

A Processing job SHALL be unique per batch, subject and stage, and every attempt SHALL bind exactly one immutable canonical input with its SHA-256, one command and one profile. Queuing a stage again SHALL end the job's nonterminal work and supersede its open questions, and leave earlier inputs, messages, proposals and answers unchanged. In a batch on an input earlier than `/7`, and for a lead job, it SHALL supersede the job's nonterminal attempts and create the next numbered attempt at once. A `/7` Research or Images job SHALL instead become unclaimed under a new queue generation, naming no current attempt. How a lot group then claims it, seals and numbers the attempt its lots share, and goes on for its other lots when one lot leaves, is specified by "Research and Images sessions serve lot groups" and "Lots leave a group individually" in processing-agent-sessions, and is not restated here.

#### Scenario: Re-queue a stage

- **GIVEN** a Research job, in a batch on an input earlier than `/7`, whose attempt 1 is waiting for an answer
- **WHEN** the operator starts Research for that lot again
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

Starting Processing SHALL require an idempotency key and the expected capture revision, and SHALL refuse an archived batch, a retired lot, or a selection that names no stage the batch's pipeline starts. A start can name Research, Images and Inventory.

In a batch whose pipeline version is `/7`, a start SHALL start only Research and Images, and only the lot stages Match allows, in the mode Match's outcome sets, as processing-match specifies. A lot stage Match holds SHALL be skipped, and when no selected lot stage qualifies the start SHALL fail with `match_waiting` (409). The accepted lot stages SHALL wait unclaimed for a lot group, and the receipt SHALL name their jobs with no attempt IDs.

In a batch on an earlier input, each selected stage SHALL be queued with its own attempt, which does not depend on another stage's attempt. Inventory SHALL be refused with `inventory_waiting` (409) until the lot's Research and Images results are current.

An attempt MUST NOT be sealed unless a private processing-channel secret is configured, and a start that would seal one SHALL fail with `processing_channel_unconfigured` (503).

#### Scenario: Channel secret missing

- **GIVEN** no processing-channel secret of at least 32 bytes is configured, and a batch on an input earlier than `/7`
- **WHEN** the operator starts Research for a lot
- **THEN** the request fails with `processing_channel_unconfigured` (503) and nothing is queued, while retained reads and cancellation still work.

#### Scenario: Start several stages

- **GIVEN** a lot in a batch on an input earlier than `/7`
- **WHEN** the operator starts Research and Images for it
- **THEN** two jobs are queued, neither depends on the other's attempt, and the receipt lists the job and attempt IDs.

#### Scenario: Start under `/7`

- **GIVEN** a `/7` batch with one lot whose Match outcome allows Research and Images, and one lot Match holds
- **WHEN** the operator starts Research and Images for both
- **THEN** the first lot's two jobs wait unclaimed for a lot group, the held lot is skipped, and the receipt names the two jobs with no attempt IDs.

#### Scenario: Match holds every selected lot

- **GIVEN** a `/7` batch whose selected lots Match all holds
- **WHEN** the operator starts Research for them
- **THEN** the start fails with `match_waiting` (409) and nothing is queued.

#### Scenario: No stage the pipeline starts

- **GIVEN** a batch whose pipeline version is `/7`
- **WHEN** a start names only Inventory
- **THEN** the start fails with `unsupported_processing_stage` (422) and nothing is queued.

#### Scenario: Removed stage name

- **GIVEN** any batch
- **WHEN** a start names `reading` or `identifying`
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

### Requirement: Processing durable command dispatch

Each attempt's command and outbox row SHALL commit with the domain change that created it, and a dispatcher SHALL deliver eligible rows to DBOS under the stable workflow ID `processing:<attempt id>` with the handler version as application version. An existing workflow SHALL be acknowledged only if its identity, queue, version and complete arguments equal the retained command, and the worker SHALL recheck its handler version, payload, profile and channel binding at claim.

#### Scenario: Bounded eligible delivery

- **GIVEN** more than ten queued current attempts with ready predecessors for the configured actor, target and context
- **WHEN** the dispatcher runs once
- **THEN** it delivers the ten oldest commands, and attempts that are not current, have unready predecessors, or belong to another handler or scope are not delivered.

#### Scenario: Redelivery of the same command

- **GIVEN** a command whose DBOS workflow was enqueued but whose acknowledgement was lost
- **WHEN** the dispatcher delivers it again
- **THEN** the existing workflow is compared argument by argument, found equal and acknowledged, and no second workflow starts.

#### Scenario: Conflicting existing workflow

- **GIVEN** an existing workflow with the same ID but a different application version or arguments
- **WHEN** the dispatcher delivers the command
- **THEN** the outbox row records a durable `version_conflict` or `payload_conflict`, leaves the eligible set and is not retried, and unrelated eligible rows are still delivered.

#### Scenario: Retained command from an older handler

- **GIVEN** a queued attempt whose retained command names an earlier handler version
- **WHEN** a newer worker runs
- **THEN** the command is not executed under the newer build, the attempt shows the `worker_version_conflict` blocker, and an explicit fresh attempt is needed.
