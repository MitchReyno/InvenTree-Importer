# provider-runtime Specification

## Purpose

Provider usage is gated and supervised outside the web process. This capability covers the gates shared by the agent session workers: explicit worker startup, one supervisor per actor, a provider and model resolved from saved Agent settings, the selected authentication route, an allowlisted child environment and bounded, reaped child processes. The session tool boundary, resume and slots are specified by processing-agent-sessions. Native support stays labelled `native_unverified`: these requirements describe what the code enforces, not live provider behavior.

## Requirements

### Requirement: Provider web process never launches inference

The web process SHALL only register Agent settings, session history and Processing routes and queue durable commands. In an enabled personal VM deployment it MAY relay authenticated operator credential-management requests to the paired runner without starting inference. It MUST NOT import or launch an agent worker, a provider CLI or the session tool server, whether on startup, page load, settings save or a Processing start.

#### Scenario: Save an agent default

- **GIVEN** the web process running with a native profile and no agent worker
- **WHEN** the operator saves a provider, authentication and model default
- **THEN** the settings are stored and no provider process is started.

#### Scenario: Start work with no worker running

- **GIVEN** no agent worker running
- **WHEN** the operator starts Processing for a lot
- **THEN** the attempt and its command are queued and stay queued; no inference happens until a separately started worker claims the command.

### Requirement: Provider worker startup gates

Each agent worker SHALL be a separately started process that refuses to start unless its matching processing profile and channel secret are configured, its database and scheduler URLs are loopback PostgreSQL, its agent state root is an absolute directory owned by the worker user with no group or other access and no symbolic link, and the database schema is compatible. Refusals SHALL report only a fixed safe code.

#### Scenario: Remote database

- **GIVEN** an agent database URL that is not on 127.0.0.1, localhost or ::1
- **WHEN** the worker starts
- **THEN** it stops with `local_agent_database_required` before connecting.

#### Scenario: Shared state directory

- **GIVEN** an agent state root readable by other users
- **WHEN** the worker starts
- **THEN** it stops with `private_agent_state_required`.

#### Scenario: Incompatible schema

- **GIVEN** a database whose schema version the worker does not support
- **WHEN** the worker starts
- **THEN** it stops with `database_version_quarantined` and claims no work.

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

No provider or model SHALL be selected implicitly: sealing a provider session attempt whose stage resolves to no provider and model MUST fail with `agent_settings_required` (409). A command that seals its attempt at once, such as starting the Examine lead fresh, SHALL be refused with that error. A `/7` lot stage, which is queued unclaimed and sealed only when a lot group claims it, SHALL stay unclaimed while its stage resolves to no provider and model, and no attempt is sealed for it. The saved default is a default provider that is on. A `synthetic-session/1` attempt seals no selection and needs no default.

**Resolution.** Each attempt SHALL seal the provider, authentication mode and model resolved for its stage, plus the settings revision it read:

- **The step's own choice.** Used when the step names a provider that is on and a model for it. The authentication mode is the one saved for that provider.
- **Otherwise the default.** The default provider, with its authentication mode and default model.

Later settings changes SHALL neither rewrite nor invalidate a sealed attempt.

**Settings writes.** Writes SHALL compare the expected revision and fail with `revision_conflict` (412) when it moved on. A write SHALL fail with `invalid_agent_settings` (422) and change nothing when any of these holds:

- a provider is on but the default provider is missing or off;
- no provider is on but a default provider or a step choice is set;
- a provider that is on, or a step choice, has a model that doesn't match the model ID pattern;
- a step names a provider that is off.

Saved settings with no provider on remain valid to load, and queuing then behaves as with no saved default, in each of the two cases above. A page save (`page_save: 1`) SHALL also be refused when no provider is on, so a new write can't store that state.

#### Scenario: No default saved

- **GIVEN** the `native-agent/3` profile and a failed Examine lead, with saved Agent settings in which Examine resolves to no provider and model
- **WHEN** the operator starts the lead fresh
- **THEN** the command fails with `agent_settings_required` and nothing is queued.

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

### Requirement: Provider authentication route without fallback

A native attempt SHALL use only its sealed authentication route, with no fallback to another route, provider or model. For the shared VM profile only:

- a sealed Claude subscription turn MAY use a configured operator setup-token as its exclusive credential;
- a Codex subscription turn MAY use the guest's managed ChatGPT login;
- an API-key turn SHALL use the key version in use in the guest, named in its turn command at dispatch, never a host worker environment variable.

Without the credential required by the sealed route, the attempt SHALL settle `waiting_for_login` without starting a turn.

#### Scenario: Route-specific invocation

- **GIVEN** attempts sealed for each provider and route
- **WHEN** their children are started
- **THEN** Codex API-key mode uses the fixed OpenAI Responses endpoint provider, Claude API-key mode runs bare, subscription mode never runs bare, and Codex subscription mode requires a ChatGPT account in the dedicated Codex home.

#### Scenario: Claude subscription not signed in

- **GIVEN** an attempt sealed for Claude subscription using native CLI login
- **WHEN** the CLI's auth status is not a claude.ai first-party login
- **THEN** no turn starts and the attempt settles `waiting_for_login`.

#### Scenario: API key missing

- **GIVEN** an attempt sealed for Codex API key, with no `OPENAI_API_KEY` in the worker environment on a host profile, or no OpenAI key in use in the guest on the shared VM profile
- **WHEN** the worker runs it
- **THEN** no child is started and the attempt settles `waiting_for_login`.

#### Scenario: Shared VM ignores the worker's key

- **GIVEN** the shared VM profile, an attempt sealed for Claude API key, an `ANTHROPIC_API_KEY` in the worker environment and no key in use in the guest
- **WHEN** the worker runs it
- **THEN** the worker's key is not sent to the guest, no turn starts and the attempt settles `waiting_for_login`.

#### Scenario: Personal runner receives a revoked setup-token

- **WHEN** Claude rejects the configured subscription credential
- **THEN** the runner reports authentication required and never retries using an API key or cached account.

#### Scenario: Refused API key

- **WHEN** the provider rejects the API key in use during a turn
- **THEN** the attempt reports authentication required and never retries with a subscription or the other provider.

### Requirement: Provider child environment allowlist

For existing host profiles a provider child SHALL receive only `PATH`, `HOME`, `USER`, `LOGNAME`, `LANG`, `LC_ALL`, `SHELL`, `SYSTEMROOT`, a private `TMPDIR`, a dedicated `CODEX_HOME` for Codex, and the selected key only in API-key mode. It MUST NOT receive application, channel or inventory credentials, proxies, alternate endpoints or OAuth tokens, and a customised Codex home SHALL be refused.

#### Scenario: Hostile parent environment

- **GIVEN** a worker environment that also holds a database URL, a proxy, an alternate API base URL and an OAuth token
- **WHEN** a provider child is started
- **THEN** none of them reach the child.

#### Scenario: Customised Codex home

- **GIVEN** a dedicated Codex home containing `config.toml`
- **WHEN** a Codex attempt starts
- **THEN** it is refused with `agent_home_customizations_refused` before the app server is launched.

#### Scenario: Shared VM token isolation

- **WHEN** a shared VM provider process starts
- **THEN** the runner injects the configured setup token only for the selected Claude subscription route and the API key version in use only for that provider's API-key route, and strips unrelated credentials and endpoints. On a tool profile the provider runs in the tool worker. Its paired supervisor and egress sidecar receive no key.

### Requirement: Provider bounded supervision and reap

Provider children SHALL be bounded to 256 KiB per frame, 2 MiB output, 128 KiB stderr and 5 minutes, except a session turn, which keeps its profile's byte limits and the session runner's deadline. A session turn SHALL be aborted when its attempt's durable state, polled every 500 ms, stops being running. An aborted child's process group SHALL be killed and confirmed absent before settlement. A turn that reached inference SHALL NOT be run again as a retry; requeueing a session before its turn starts, as processing-agent-sessions allows, is not a retry. Which state a turn settles in, and when its raw output is kept, are specified by processing-agent-sessions and are not restated here; raw output SHALL be retained only as the bounded, redacted record defined there. Raw output SHALL NOT reach application logs or error messages.

#### Scenario: Outcome mapping

- **GIVEN** a session turn that is aborted after its child started
- **WHEN** the session runner settles it
- **THEN** the child's process group is confirmed absent first, the turn is not run again as a retry, the state it settles in is the one processing-agent-sessions specifies for that cause, and credentials are neither retained nor published.

#### Scenario: Raw output stays out of logs

- **GIVEN** a host API-key session turn whose CLI prints an accepted JSON frame containing the session capability on stdout and an error on stderr
- **WHEN** the turn fails and is settled
- **THEN** neither line appears in the server log, the failure diagnostic or any error response. Whether a raw output record is kept for the turn, and what it holds, are as processing-agent-sessions specifies.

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
