## MODIFIED Requirements

### Requirement: Processing job and attempt identity

A Processing job SHALL be unique per batch, subject and stage, and every attempt SHALL bind exactly one immutable canonical input with its SHA-256, one command and one profile. Queuing a stage again SHALL end the job's nonterminal work and supersede its open questions, and leave earlier inputs, messages, proposals and answers unchanged. In a batch on an input earlier than `/7`, and for a lead job, it SHALL supersede the job's nonterminal attempts and create the next numbered attempt at once. A `/7` Research or Images job SHALL instead become unclaimed under a new queue generation, naming no current attempt. How a lot group then claims it, seals and numbers the attempt its lots share, and goes on for its other lots when one lot leaves, is specified by "Research and Images sessions serve lot groups" and "Lots leave a group only for these causes" in processing-agent-sessions, and is not restated here.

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
