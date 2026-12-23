## ADDED Requirements

### Requirement: Host sessions run under the host stage profile

Provider sessions run directly on the host SHALL run under `native-agent/3`, which seals only `bench-intake-input/7` inputs, keeps `native_unverified`, and has its own base instructions, stage packs and guides, each pinned by digest and checked at claim and by `read_guide` as for `shared-vm-agent/4`. The web process and the session worker SHALL refuse `native-agent/2` and `shared-vm-agent/1` as their configured profile.

#### Scenario: Host lot session seals a stage input

- **GIVEN** a server configured with `native-agent/3`, saved Agent settings resolving Research to Claude, and a lot whose Match allows Research
- **WHEN** a lot group claims the lot
- **THEN** the lot's input is `bench-intake-input/7` with profile `native-agent/3`, the stage tool profile current `/7` inputs seal, the host Research pack's digest and `session_route` `local`, and its web setting sealed off

#### Scenario: Host pack changed after sealing

- **GIVEN** a queued `native-agent/3` attempt whose stored Research pack no longer gives the digest its input sealed
- **WHEN** the session worker claims it
- **THEN** the claim refuses it as `agent_input_invalid` and no provider turn starts

#### Scenario: Retired host or plain VM profile configured

- **GIVEN** `INTAKE_PROCESSING_PROFILE` set to `native-agent/2` or `shared-vm-agent/1`
- **WHEN** the web process or the session worker starts
- **THEN** it refuses the profile as unsupported and serves no request and claims no work

#### Scenario: Host Research without web

- **GIVEN** a `native-agent/3` Research session in full mode whose brief and evidence hold no datasheet
- **WHEN** it publishes `research/1` with a `datasheet.url`
- **THEN** the publication is refused as `web_source_unavailable`, a correctable result, nothing is stored, and the session can publish again citing only delivered evidence, notes and proposals; a datasheet given as a retained batch PDF (`datasheet.version`) with delivered sources is accepted

### Requirement: Synthetic sessions run only on the host

`synthetic-session/1` SHALL run only in the host session worker, on the local route. The web process and the session worker SHALL refuse at startup an `INTAKE_SYNTHETIC_ROUTE` other than `local` with `unsupported_synthetic_route`. No synthetic manifest SHALL run in a guest, and no VM lane SHALL be offered without a provider.

#### Scenario: Bridge route configured

- **GIVEN** `INTAKE_SYNTHETIC_ROUTE=bridge` on the web process or the session worker, with or without a database
- **WHEN** it starts
- **THEN** it exits with `unsupported_synthetic_route` before listening or claiming work

#### Scenario: Synthetic manifest reaches a guest

- **GIVEN** a guest that receives a command whose manifest is `synthetic-session/1`
- **WHEN** it validates the manifest
- **THEN** it refuses with `invalid_profile` and starts nothing

#### Scenario: Relay without a provider route

- **GIVEN** `tooling/deployment/bridge/relay.mjs` started with no subscription flag and no `INTAKE_VM_API_KEY_PROVIDER`
- **WHEN** it starts
- **THEN** it refuses to run and offers no lane, and a coordinator that receives a `bench-lane/2 none none plain` offer closes the connection

## MODIFIED Requirements

### Requirement: Session tool boundary

An agent session SHALL reach the application only through an app-owned tool server scoped to that session. Its common intake tools SHALL be exactly these:

- status
- read_batch, record_observation, propose_lot and regroup (the Examine lead session only)
- propose
- ask
- reply
- fetch_evidence
- read_inbox

A session run on the host (`native-agent/3`) SHALL have no shell, filesystem, web, arbitrary code execution, collaboration, image generation, arbitrary MCP, inventory-write or approval tools. User skill catalogues and deferred callable tools outside this boundary MUST NOT be available.

A session whose input is `bench-intake-input/7` (`native-agent/3`, `shared-vm-agent/4` or `synthetic-session/1`) SHALL be offered, on its intake tool server, the common tools above, with the Examine lead keeping read_batch, record_observation, propose_lot and regroup, plus its stage's tools from "Stage tool sets", and no other intake tools. The prohibition above governs host sessions; a VM or synthetic `/7` session's built-in and web tools are those of its profile, as "Stage tool sets" states.

**Codex's own tools.** Codex offers the model tools of its own: list_mcp_resources, list_mcp_resource_templates and read_mcp_resource, which no configuration removes, and request_user_input. In every Codex session, on the host or in the VM, a list_mcp_resources or list_mcp_resource_templates call that names no server SHALL be allowed, because it can list nothing: admission SHALL refuse a session unless the intake server is the only MCP server and reports no resources capability, no resources and no resource templates. Any other tool call that Codex reports and that isn't the session's own SHALL end the turn as a refused tool, including a listing that names a server and a read_mcp_resource call. So SHALL any request Codex sends the app. A call Codex refuses by itself, without reporting it, doesn't reach the app and MAY leave the turn running.

#### Scenario: Session starts with only app tools

- **GIVEN** a queued `native-agent/3` attempt for Claude or Codex
- **WHEN** the adapter starts the provider session
- **THEN** the adapter admits only a provider version covered by offline full-surface qualification, verifies the required effective configuration and scoped MCP tools before each fresh or resumed turn, and refuses unknown versions or configuration drift. Runtime checks reject forbidden tool events. Offline qualification does not attest the exact tool list of each subscription request.

#### Scenario: Codex lists MCP resources

- **GIVEN** a running Codex session, on the host or in the VM, whose model calls list_mcp_resources and list_mcp_resource_templates without naming a server
- **WHEN** Codex reports each call starting and completing
- **THEN** the turn continues, and what the session goes on to propose is published

#### Scenario: Codex uses another tool of its own

- **GIVEN** a running Codex session
- **WHEN** Codex reports a read_mcp_resource call, a resource listing that names a server, or another server's tool of the same name, or sends the app a request
- **THEN** the turn ends as a refused tool

#### Scenario: Intake server with a resource

- **GIVEN** a Codex session whose MCP server status reports a resources capability, a resource or a resource template, or lacks either list
- **WHEN** the session is admitted
- **THEN** it is refused before any input is sent

#### Scenario: Wrapped or deferred tools

- **GIVEN** a provider exposes exec-wrapped intake tools or a deferred advisor tool
- **WHEN** a fresh or resumed turn is admitted
- **THEN** that configuration fails offline qualification or is refused by admission/runtime checks; a runtime refusal does not undo an already executed action. An incomplete init list alone is not qualification evidence.

#### Scenario: Host Images session's tool list

- **GIVEN** a `native-agent/3` Images session
- **WHEN** admission compares its intake tool list
- **THEN** the list holds the common tools plus read_lot, read_guide, inspect_region, preview_images and propose_images, and the provider reports no built-in, shell or web tool

### Requirement: Waiting does not hold capacity

The number of agent sessions actively running provider turns SHALL be limited by a configurable concurrency limit. The default is 3, and it is set in Agent settings. A session that is waiting for input, paused or finished SHALL NOT count against the limit. Queued or resuming sessions SHALL start in queue order as slots free.

#### Scenario: Fourth session queues

- **GIVEN** a concurrency limit of 3 and three running sessions
- **WHEN** a fourth session becomes ready
- **THEN** it shows as queued, and it starts when one of the three finishes or goes to waiting.

### Requirement: Authoritative citations for fetched evidence

A successful fetch_evidence delivery SHALL include the complete source reference accepted by proposal validation, including exact evidence/version identity and authoritative SHA-256. Preview and crop bytes MUST NOT be mistaken for the cited original version's digest. Merely receiving a notice or knowing a digest SHALL NOT establish delivery authority.

For `/7` sessions, when citation validation reads, a photo citation SHALL have delivery authority exactly when a release for a view of that version is persisted on the current attempt. The citing lot's own evidence scope and the existing validity checks SHALL still apply. Nothing else about the fetch, connection, request order, commit acknowledgement or worker restart SHALL decide it. A recorded release SHALL survive a worker restart for that attempt; a version with no persisted release MAY be fetched again to obtain one. A question's figures SHALL show only pages delivered to the session, a separate page-level check.

The component that hands a fetched image to the session SHALL record its release only after the handover: for a host session, the intake tool server when the HTTP response carrying an `ok` reply with the image and a `view_seq` emits `finish`, for every such reply in that response; for a VM tool session, the coordinator once the guest acknowledges the reply; for a synthetic session, which runs only on the host, the driver once it has inspected a result carrying the image. A reply whose response does not finish, or that the guest does not acknowledge, SHALL record no release; a prepared view or a turn abort SHALL decide nothing by itself. Where the release is recorded after the reply, the server SHALL, when it checks the hold for a request, wait for the attempt's releases registered and unresolved at that check, for at most the same bound the VM route uses, before the request runs; when the client sent the request SHALL NOT matter.

#### Scenario: New evidence during a session

- **GIVEN** a same-batch evidence notice delivered to the citing lot after the initial manifest
- **WHEN** the session successfully fetches that version (for `/7`, with a release of that version persisted on the attempt when the citation is validated) and cites the returned source reference
- **THEN** source validation accepts the delivered reference subject to existing currentness checks.

#### Scenario: Failed or unauthorized fetch

- **GIVEN** a wrong-batch version, failed byte delivery, or an exhausted image budget on inline delivery (file delivery does not spend that budget)
- **WHEN** fetch_evidence is attempted and the session then cites that version, and no release of that version is persisted on the attempt when the citation is validated
- **THEN** that fetch grants no delivery authority and the citation is refused.

#### Scenario: Released view after a restart

- **GIVEN** a `/7` session with two photo versions in the citing lot's own evidence scope, and a release of the first persisted on the attempt before the worker restarts
- **WHEN** the worker restarts, the same attempt continues and cites both in otherwise valid citations, and no release of the second is persisted when they are validated
- **THEN** the first version's release is still persisted and its citation is accepted, and the second citation is refused.

#### Scenario: Host release follows the response

- **GIVEN** a `native-agent/3` session on a `/7` input and an `ok` `fetch_evidence` reply carrying an image content block and a `view_seq`
- **WHEN** the reply's HTTP response emits `finish`, or instead closes before `finish`
- **THEN** the tool server attempts the view's release in the first case and attempts none in the second, whatever the turn or client did meanwhile

### Requirement: Instructions describe the VM web tools

A VM tool session's fixed instructions SHALL say:

- use search to find sources;
- `WebFetch` returns a summary, so use it to find and skim pages;
- use `curl` for raw pages and documents such as PDF datasheets, where exact values come from;
- cite web facts by URL in the proposal's sources.

Sessions without web tools SHALL receive no web guidance. A host session's base instructions, stage packs and guides SHALL name no web tool, web site or guest workspace, and SHALL say that the session has no web access, so it works from its brief, the batch's evidence and documents and the catalogue vocabulary.

#### Scenario: Host session

- **GIVEN** a `native-agent/3` session
- **WHEN** it opens
- **THEN** its instructions, stage pack, guide sections and opening message mention no web tools, and its instructions say it has no web access

### Requirement: Agent-reported web page sources

A proposal MAY cite a web page by URL in its top-level sources, with an optional title and the time the agent says it read it. The app SHALL show such a source as reported by the agent, with no saved copy, and SHALL NOT treat it as verified evidence. A cited URL SHALL be an absolute `https` or `http` URL of at most 2048 characters. A session run on the host (`native-agent/3`) has no web access, so a `/7` publication from it that carries a web address in any field SHALL be refused as `web_source_unavailable`, a correctable result: a `web_page` source anywhere (top-level sources, a value's or an alternative's sources, identity evidence) or a `datasheet.url`. Its `propose` description SHALL NOT offer web-page sources or a datasheet URL.

#### Scenario: Cited datasheet

- **GIVEN** a VM Research session sealed with public web pages on that read a datasheet with WebFetch
- **WHEN** it proposes an identity citing that URL
- **THEN** the proposal is accepted without the URL counting as delivered evidence, its source chip reads "Web page" marked agent-reported, and the session page lists the URL as a web read linked to that proposal.

#### Scenario: Invalid URL

- **GIVEN** a proposal citing `file:///etc/passwd` or a URL over 2048 characters
- **WHEN** the tool server validates it
- **THEN** it returns a correctable validation result naming the source, and nothing is stored.

#### Scenario: Host session cites a web page

- **GIVEN** a `native-agent/3` Research session
- **WHEN** it proposes `research/1` listing a web page in its top-level sources with a value citing that page, or with a `datasheet.url`
- **THEN** the tool server returns `web_source_unavailable`, nothing is stored, and a synthetic or VM session's identical proposal is still accepted, since the page it cites is listed among its own sources
