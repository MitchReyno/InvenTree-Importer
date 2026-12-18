# Capability delta

## MODIFIED Requirements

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

## REMOVED Requirements

### Requirement: Processing actor lane

**Reason**: The one-shot Processing pipeline is removed; Bench Intake runs agent sessions only. No attempt holds the actor lane, and the `bench-research` queue is gone. Session concurrency is the slot limit in processing-agent-sessions.

**Migration**: None. A row that still names a lane holder is test data and is removed with its batch.

### Requirement: Processing lane release

**Reason**: The one-shot Processing pipeline is removed; Bench Intake runs agent sessions only. Nothing claims the lane, so nothing releases it.

**Migration**: None. Session slots are released as processing-agent-sessions specifies.

### Requirement: Processing envelope authentication

**Reason**: The one-shot Processing pipeline is removed; Bench Intake runs agent sessions only. Runner envelopes were the single-result runners' output channel; sessions publish through the session tool server.

**Migration**: None. Session tool authentication is specified by "Session tool boundary" in processing-agent-sessions.

### Requirement: Processing stale output retention

**Reason**: The one-shot Processing pipeline is removed; Bench Intake runs agent sessions only. It applied to runner envelopes only.

**Migration**: None. Session proposals go stale as processing-stage-pipeline specifies.

### Requirement: Processing questions end the command

**Reason**: The one-shot Processing pipeline is removed; Bench Intake runs agent sessions only. A session question does not end its turn.

**Migration**: None. See "Non-blocking questions with assumptions" in processing-stage-pipeline.

### Requirement: Processing answer continuation

**Reason**: The one-shot Processing pipeline is removed; Bench Intake runs agent sessions only. Answers no longer queue a continuation attempt.

**Migration**: None. Session answers are specified by "Stepped answers reach the session" in processing-agent-sessions, and Match answers by processing-match.

### Requirement: Processing proposals grant no human authority

**Reason**: The one-shot Processing pipeline is removed; Bench Intake runs agent sessions only. The checks it names ran on runner envelopes.

**Migration**: None. Session proposals stay suggestions under capture-inference-preferences, processing-lot-forming and review-records.

### Requirement: Processing exact predecessor lineage

**Reason**: The one-shot Processing pipeline is removed; Bench Intake runs agent sessions only. Session stages do not chain attempts through stored dependencies.

**Migration**: None. Stage order and stale pins are specified by processing-stage-pipeline.

### Requirement: Processing input currentness

**Reason**: The one-shot Processing pipeline is removed; Bench Intake runs agent sessions only. It described single-result inputs.

**Migration**: None. Session currentness is "Evidence-based currentness" in processing-stage-pipeline.

### Requirement: Processing interruption without revival

**Reason**: The one-shot Processing pipeline is removed; Bench Intake runs agent sessions only. It described the single-result runner and its research child.

**Migration**: None. Session recovery is specified by the held-capacity and resume requirements in processing-agent-sessions.
