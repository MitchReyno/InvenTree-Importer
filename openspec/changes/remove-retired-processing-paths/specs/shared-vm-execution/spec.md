# Capability delta

## MODIFIED Requirements

### Requirement: Claude VM tool surface

A Claude `shared-vm-agent/4` session SHALL be admitted only when it reports exactly `Bash`, `Read`, `Write`, `Edit`, `Glob`, `Grep`, `WebSearch` and `WebFetch` plus the app's MCP tools, with no slash commands, setting sources or other MCP servers. Using any other tool SHALL end the turn with `agent_tool_refused`.

#### Scenario: Claude session admitted

- **GIVEN** a Claude VM tool session whose CLI reports exactly the listed tools and the app's MCP server
- **WHEN** admission runs
- **THEN** the turn starts, and a `WebSearch`, `WebFetch`, `Glob` or `Grep` call doesn't end it

#### Scenario: Unexpected Claude tool

- **GIVEN** a Claude VM tool session whose CLI reports an extra tool such as `Agent` or `NotebookEdit`
- **WHEN** admission runs
- **THEN** the turn is refused before the opening message is sent

### Requirement: Codex VM tool surface

A Codex `shared-vm-agent/4` session SHALL be admitted only when its effective config has the shell, image viewing and `web_search = "live"`, with code mode, apps, plugins, memories, multi-agent, bundled skills and the request-permissions tool off. Its turns SHALL accept command, file change, image view and `webSearch` items as well as app tool calls.

#### Scenario: Codex search item

- **GIVEN** a Codex VM tool session
- **WHEN** the agent runs a web search
- **THEN** the `webSearch` item is accepted and the turn continues

#### Scenario: Codex feature switched on

- **GIVEN** a Codex VM tool session whose effective config has `features.apps` on, or web search not `live`
- **WHEN** admission runs
- **THEN** the session is refused with `agent_policy_refused`

### Requirement: Scoped guest execution and tool access

The guest SHALL provide a distinct working directory per session, shell, script execution, readable images and PDFs, and a clean browser profile. Only authenticated attempt-scoped bridge operations SHALL reach application data. The deployed network policy SHALL restrict private destinations and host mounts independently of provider configuration. A `shared-vm-agent/4` tool session's only network route SHALL be its turn's egress proxy, which allows the selected provider's hosts and, only when the attempt was sealed with public web access, public destinations. `shared-vm-agent/1` sessions keep their provider-only egress. Jobs running as the same guest user share a trust domain and may read files or credentials accessible to that user.

#### Scenario: Research a component

- **WHEN** a session sealed with public web access requests authorized evidence, crops the image with its own script and reads a public datasheet through the egress proxy
- **THEN** it can submit a proposal citing the authorized version, while its scoped bridge request for unrelated evidence is refused and host files, PostgreSQL and InvenTree remain inaccessible.

#### Scenario: Attempt to reach protected services

- **WHEN** a guest script tries to reach the host, LAN, tailnet, database, InvenTree, cloud metadata, management interface, or invokes another session's tools using its own capability
- **THEN** network policy or application authorization refuses the operation, including redirected and IPv6 requests, and no retained inventory changes.

#### Scenario: Public web access off

- **GIVEN** an attempt sealed with public web access off
- **WHEN** its session runs `curl` or `WebFetch` against a public site
- **THEN** the egress proxy refuses the connection, and the provider connection keeps working
