## MODIFIED Requirements

### Requirement: Provider authentication route without fallback

A native attempt SHALL use only its sealed authentication route, with no fallback to another route, provider or model. For the shared VM profile only:

- a sealed Claude subscription turn MAY use a configured operator setup-token as its exclusive credential;
- a Codex subscription turn MAY use the guest's managed ChatGPT login;
- an API-key turn SHALL use the key version in use in the guest, named in its manifest at dispatch, never a worker environment variable.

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
- **THEN** the runner injects the configured setup token only for the selected Claude subscription route and the API key version in use only for that provider's API-key route, and strips unrelated credentials and endpoints.
