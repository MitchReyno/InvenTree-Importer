## MODIFIED Requirements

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

Saved settings with no provider on remain valid to load, and queuing then behaves as with no saved default, in each of the two cases above. A page save (`page_save: 1`) SHALL also be refused when no provider is on, so a new write can't store that state.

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
