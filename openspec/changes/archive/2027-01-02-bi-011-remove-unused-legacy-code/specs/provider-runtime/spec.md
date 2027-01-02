## MODIFIED Requirements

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
