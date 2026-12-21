## ADDED Requirements

### Requirement: Host sessions run under the host stage profile

Provider sessions run directly on the host SHALL run under `native-agent/3`, which seals only `bench-intake-input/7` inputs, keeps `native_unverified`, and has its own base instructions, stage packs and guides, each pinned by digest and checked at claim and by `read_guide` as for `shared-vm-agent/4`. The web process and the session worker SHALL refuse `native-agent/2` and `shared-vm-agent/1` as their configured profile.

#### Scenario: Host lot session seals a stage input

- **GIVEN** a server configured with `native-agent/3`, saved Agent settings resolving Research to Claude, and a lot whose Match allows Research
- **WHEN** a lot group claims the lot
- **THEN** the lot's input is `bench-intake-input/7` with profile `native-agent/3`, tool profile `native-session-stage-tools/1`, the host Research pack's digest and `session_route` `local`, and its web setting sealed off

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
- **WHEN** it publishes
- **THEN** its `research/1` cites only delivered evidence, notes and proposals, lists no web page, and leaves the values no delivered source gives empty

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

A session run on the host (`native-agent/3`) SHALL have no shell, filesystem, web, arbitrary code execution, collaboration, image generation, arbitrary MCP, inventory-write or approval tools. Codex MAY expose only the previously accepted inert exceptions list_mcp_resources, list_mcp_resource_templates, read_mcp_resource and request_user_input: the intake server SHALL expose no resources and server-initiated requests SHALL be refused. User skill catalogues and deferred callable tools outside this boundary MUST NOT be available.

A session whose input is `bench-intake-input/7` (`native-agent/3`, `shared-vm-agent/4` or `synthetic-session/1`) SHALL be offered, on its intake tool server, the common tools above, with the Examine lead keeping read_batch, record_observation, propose_lot and regroup, plus its stage's tools from "Stage tool sets", and no other intake tools. The prohibition above governs host sessions; a VM or synthetic `/7` session's built-in and web tools are those of its profile, as "Stage tool sets" states.

#### Scenario: Session starts with only app tools

- **GIVEN** a queued `native-agent/3` attempt for Claude or Codex
- **WHEN** the adapter starts the provider session
- **THEN** the adapter admits only a provider version covered by offline full-surface qualification, verifies the required effective configuration and scoped MCP tools before each fresh or resumed turn, and refuses unknown versions or configuration drift. Runtime checks reject forbidden tool events. Offline qualification does not attest the exact tool list of each subscription request.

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

For `/7` sessions, delivery authority SHALL be a release recorded for the view on the current attempt. A recorded release SHALL survive a worker restart for that attempt; a view without one SHALL be fetched again.

The component that hands a fetched image to the session SHALL record its release only after the handover: for a host session, the intake tool server once the reply carrying the image has been written in full to the provider's connection; for a VM tool session, the coordinator once the guest acknowledges the reply; for a synthetic session on the local route, the driver once it has inspected a result carrying the image; for a synthetic session on the VM bridge, the coordinator once it has sent a result carrying the image to the guest. A reply that is not written, sent or acknowledged SHALL record no release. Where the release is recorded after the reply, the session's next tool request SHALL wait for that release to commit, for at most the same bound the VM route uses, before it runs.

#### Scenario: New evidence during a session

- **GIVEN** a same-batch evidence notice delivered after the initial manifest
- **WHEN** the session successfully fetches that version and cites the returned source reference
- **THEN** source validation accepts the delivered reference subject to existing currentness checks.

#### Scenario: Failed or unauthorized fetch

- **GIVEN** a wrong-batch version, failed byte delivery or exhausted budget
- **WHEN** fetch_evidence is attempted
- **THEN** no delivery authority is granted and a subsequent citation is refused; after worker restart evidence must be fetched again under the existing delivery rules.

#### Scenario: Released view after a restart

- **GIVEN** a `/7` session whose fetch of a photo has a recorded release, and another fetch whose release was never recorded
- **WHEN** the worker restarts and the same attempt continues and cites both
- **THEN** the released view's citation is accepted, and the other is refused until the photo is fetched again.

#### Scenario: Host citation right after a fetch

- **GIVEN** a `native-agent/3` session whose fetch_evidence reply carrying a photo has been written in full
- **WHEN** its next tool call publishes a proposal citing that photo
- **THEN** the call runs after the release commits and the citation is accepted

#### Scenario: Host reply not written

- **GIVEN** a `native-agent/3` session whose connection closes before a fetch_evidence reply carrying a photo is written in full
- **WHEN** the session later cites that photo without fetching it again
- **THEN** the citation is refused as unreleased

#### Scenario: Synthetic bridge citation

- **GIVEN** a synthetic `/7` Research session on the VM bridge whose fetch of its lot's first photo returned an image
- **WHEN** it publishes `research/1` citing that photo
- **THEN** the citation is accepted, because the coordinator recorded the release after sending the result to the guest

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
