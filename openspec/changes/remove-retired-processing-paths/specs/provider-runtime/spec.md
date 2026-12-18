# Capability delta

## MODIFIED Requirements

### Requirement: Provider single supervisor per actor

An agent worker SHALL hold a per-actor PostgreSQL advisory lock for its whole run, so a second supervisor for the same actor MUST fail with `agent_supervisor_already_running`. A worker SHALL also refuse to start with `agent_reap_confirmation_required` while a held session slot of that actor cannot be confirmed released (see "Unconfirmed held capacity keeps refusing" in processing-agent-sessions), and losing the lock SHALL stop the worker.

#### Scenario: Second supervisor

- **GIVEN** a running session worker for an actor
- **WHEN** another worker starts for the same actor, even with no queued work
- **THEN** it stops with `agent_supervisor_already_running`.

#### Scenario: Restart with an occupied lane

- **GIVEN** a slot still held by a turn that started a host process, from a worker that stopped abruptly
- **WHEN** a worker starts
- **THEN** it stops with `agent_reap_confirmation_required` and tells the operator to confirm the old process tree is gone before recovering the slot.

### Requirement: Provider default sealed at queue time

No provider or model SHALL be selected implicitly: sealing a provider session attempt whose stage resolves to no provider and model MUST fail with `agent_settings_required` (409). A start that seals its attempt at once SHALL be refused with that error. A `/7` lot stage, which is queued unclaimed and sealed only when a lot group claims it, SHALL stay unclaimed while its stage resolves to no provider and model, and no attempt is sealed for it. The saved default is a default provider that is on. A `synthetic-session/1` attempt seals no selection and needs no default.

**Resolution.** Each attempt SHALL seal the provider, authentication mode and model resolved for its stage, plus the settings revision it read:

- **The step's own choice.** Used when the step names a provider that is on and a model for it. The authentication mode is the one saved for that provider.
- **Otherwise the default.** The default provider, with its authentication mode and default model.

Later settings changes SHALL neither rewrite nor invalidate a sealed attempt.

**Settings writes.** Writes SHALL compare the expected revision and fail with `revision_conflict` (412) when it moved on. A write SHALL fail with `invalid_agent_settings` (422) and change nothing when any of these holds:

- a provider is on but the default provider is missing or off;
- no provider is on but a default provider or a step choice is set;
- a provider that is on, or a step choice, has a model that doesn't match the model ID pattern;
- a step names a provider that is off.

Saved settings with no provider on are valid, and queuing then behaves as with no saved default, in each of the two cases above.

#### Scenario: No default saved

- **GIVEN** the `native-agent/2` profile and no saved Agent settings
- **WHEN** the operator starts Research for a lot
- **THEN** the start fails with `agent_settings_required` and nothing is queued.

#### Scenario: A `/7` lot waits for settings

- **GIVEN** the `shared-vm-agent/4` profile, a `/7` lot whose Research was started, and saved settings in which Research resolves to no provider and model
- **WHEN** the session worker looks for lots to claim
- **THEN** the lot stays unclaimed and no attempt is sealed, and it is claimed once the settings resolve.

#### Scenario: Default changed after queuing

- **GIVEN** a queued attempt sealed with Codex and model M
- **WHEN** the default changes to Claude
- **THEN** the queued attempt still runs with Codex and model M, and only new attempts use Claude.

#### Scenario: Steps on different providers

- **GIVEN** Claude on with subscription sign-in and default model M, Codex on with API-key sign-in, the default provider Claude, and Research set to Codex model G
- **WHEN** a Research attempt and an Images attempt are queued
- **THEN** the Research attempt is sealed with Codex, API key and G, the Images attempt with Claude, subscription and M, and both with the same settings revision

#### Scenario: Invalid settings refused

- **GIVEN** a settings write with Codex off and Examine set to a Codex model
- **WHEN** it reaches the server
- **THEN** it fails with `invalid_agent_settings`, and the saved settings and revision are unchanged

#### Scenario: Existing settings carried over

- **GIVEN** settings saved before this change with provider Claude, subscription and model M
- **WHEN** the migration runs
- **THEN** Claude is on with subscription and default model M, Codex is off, Claude is the default provider, every step is "Default", and the revision is unchanged

### Requirement: Provider bounded supervision and reap

Provider children SHALL be bounded to 256 KiB per frame, 2 MiB output, 128 KiB stderr and 5 minutes, except a session turn, which keeps its profile's byte limits and the session runner's deadline. A session turn SHALL be aborted when its attempt's durable state, polled every 500 ms, stops being running. An aborted child's process group SHALL be killed and confirmed absent before settlement. A turn that reached inference SHALL NOT be run again as a retry; requeueing a session before its turn starts, as processing-agent-sessions allows, is not a retry. Which state a turn settles in, and when its raw output is kept, are specified by processing-agent-sessions and are not restated here; raw output SHALL be retained only as the bounded, redacted record defined there. Raw output SHALL NOT reach application logs or error messages.

#### Scenario: Outcome mapping

- **GIVEN** a session turn that is aborted after its child started
- **WHEN** the session runner settles it
- **THEN** the child's process group is confirmed absent first, the turn is not run again as a retry, the state it settles in is the one processing-agent-sessions specifies for that cause, and credentials are neither retained nor published.

#### Scenario: Raw output stays out of logs

- **GIVEN** a host API-key session turn whose CLI prints an accepted JSON frame containing the session capability on stdout and an error on stderr
- **WHEN** the turn fails and is settled
- **THEN** neither line appears in the server log, the failure diagnostic or any error response. When a raw output record is captured and stored for the turn, as processing-agent-sessions specifies, it holds them with the capability redacted.

#### Scenario: Reap not confirmed

- **GIVEN** a child process group still present at the end of the 2-second reap deadline, after SIGKILL escalation
- **WHEN** the adapter closes it
- **THEN** a reap-pending error is raised and the turn's slot stays held.

#### Scenario: Child ignores SIGTERM

- **GIVEN** a running child that ignores SIGTERM
- **WHEN** its job is cancelled
- **THEN** the process group is killed, its absence is confirmed before the turn is settled, and its slot is then released.

#### Scenario: Backpressured input

- **GIVEN** a child that stops reading its stdin
- **WHEN** the attempt is cancelled while a write is blocked
- **THEN** the write is interrupted and the child is reaped before the adapter returns.

## REMOVED Requirements

### Requirement: Provider tool and policy refusal

**Reason**: It described the `native-agent/1` one-turn runner, which is removed.

**Migration**: None. Session tool admission is specified by processing-agent-sessions and shared-vm-execution.

### Requirement: Provider staged evidence and single result

**Reason**: It described the `native-agent/1` request and its one proposal or question, which are removed.

**Migration**: None. Sessions fetch evidence through `fetch_evidence`, specified by processing-agent-sessions.

### Requirement: Provider runner qualification labels

**Reason**: It checked the single-result runners' declared qualification before a claim; those runners are removed.

**Migration**: None. Session profile qualification is "Evidence-based native qualification" in processing-agent-sessions.
