## MODIFIED Requirements

### Requirement: Scoped guest execution and tool access

The guest SHALL provide a distinct working directory per session, shell, script execution, readable images and PDFs, and a clean browser profile. Only authenticated attempt-scoped bridge operations SHALL reach application data. The deployed network policy SHALL restrict private destinations and host mounts independently of provider configuration. A `shared-vm-agent/4` tool session's only network route SHALL be its turn's egress proxy, which allows the selected provider's hosts and, only when the attempt was sealed with public web access, public destinations. Jobs running as the same guest user share a trust domain and may read files or credentials accessible to that user.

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

### Requirement: Host sessions keep no built-in tools

Sessions run directly on the host (`native-agent/*`) SHALL keep no built-in tools and no web search. A VM conversation admitted under an earlier tool surface SHALL NOT be resumed under this one.

#### Scenario: Host session

- **GIVEN** a `native-agent/3` session
- **WHEN** admission runs
- **THEN** its effective config must have web search disabled and no built-in tools, or the session is refused

#### Scenario: Resuming a conversation from the old tool surface

- **GIVEN** a VM conversation admitted before this tool surface
- **WHEN** a turn tries to resume it
- **THEN** the resume is unavailable and the session starts a new conversation
