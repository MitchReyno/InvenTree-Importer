## MODIFIED Requirements

### Requirement: API keys kept in the guest

The guest SHALL keep Claude and OpenAI API keys private and never return or log them. Only a page save SHALL put a checked version in use. A key SHALL serve only its own provider's checks, API-key lists and API-key turns. Only the turn container running that provider SHALL mount its selected key version read-only. Codex egress SHALL allow OpenAI's API host only for those uses.

#### Scenario: An API-key turn

- **GIVEN** Claude set to API key, with a key saved in the guest
- **WHEN** a Claude turn starts in the VM
- **THEN** it runs with that key and no subscription token, and Codex turns receive neither

#### Scenario: A plain-profile API-key turn

- **GIVEN** `shared-vm-agent/4` with Codex set to an API key saved in the guest
- **WHEN** a Codex turn starts
- **THEN** it starts on an API-key lane with only that key mounted into the provider's turn container, and a manifest naming another route is refused

#### Scenario: A tool-profile API-key turn

- **GIVEN** a tool turn dispatched with a checked key version
- **WHEN** the keeper starts the worker, paired supervisor and egress sidecar
- **THEN** only the tool worker mounts that version, and only its selected provider child receives the matching API key in its environment

#### Scenario: A subscription turn can't read the key

- **GIVEN** a Claude API key and an OpenAI API key in the guest
- **WHEN** a Claude or Codex subscription turn runs, or a Codex API-key turn runs
- **THEN** a subscription turn's container mounts no API key and a Codex subscription turn's egress refuses OpenAI's API host, even with public pages on; a Codex API-key turn mounts only the OpenAI key version its turn command names, never the Claude key

#### Scenario: Key absent

- **GIVEN** Codex set to API key with no key in the guest
- **WHEN** a Codex turn is claimed
- **THEN** no turn starts and the attempt settles `waiting_for_login`

#### Scenario: Status answer

- **GIVEN** a Claude API key in the guest
- **WHEN** the server reads provider status
- **THEN** the answer says a key is saved, with its save time and its last check's time and outcome, and holds no part of the key

### Requirement: Tool workers negotiate evidence release confirmation

Before dispatching a tool-capable VM turn, the coordinator and guest SHALL negotiate support for confirming release of evidence to the provider. Either peer SHALL refuse dispatch if its counterpart lacks support. Both delivery modes SHALL grant new citation authority only after a matching confirmation on the active turn channel.

#### Scenario: Mixed bridge versions

- **GIVEN** one peer lacks support for release confirmation
- **WHEN** the other peer negotiates a tool-capable VM turn
- **THEN** the provider turn does not start, for either inline or file delivery.

#### Scenario: A compatible bridge carries legacy-format evidence

- **GIVEN** both peers negotiated release confirmation
- **WHEN** the coordinator's response labels its format `legacy`, or carries a preview without a rendition digest
- **THEN** the guest refuses the delivery before exposing the image or confirming release, because only the current format is produced.

#### Scenario: Missing rendition metadata cannot downgrade a current image

- **GIVEN** the coordinator labels the private delivery envelope as current using its producer version
- **WHEN** the rendition metadata is missing or malformed, even if page metadata is present
- **THEN** the guest refuses the delivery before exposing the image or confirming release.
- **AND** an image envelope with a missing or unknown format label is refused.

### Requirement: Guest-staged evidence matches the delivered image

The guest SHALL stage the image a fetch_evidence delivery carries, and record that image's own SHA-256, size and dimensions with it. A staged image whose bytes don't match the delivery's stated digest SHALL be refused before the provider sees it. The cited source reference SHALL remain the original version. The guest SHALL refuse a reply whose format label is not current.

#### Scenario: Script crops a bounded delivery

- **GIVEN** a VM session that fetched a 6144 × 8160 photo, delivered at 1940 × 2576
- **WHEN** a guest script reads the staged local file
- **THEN** the file is the 1940 × 2576 image, its recorded digest matches its bytes, and the scale needed to map back to page-preview pixels is in the result.

#### Scenario: Tampered delivery

- **GIVEN** a delivery whose image bytes don't match its stated delivered digest
- **WHEN** the guest stages it
- **THEN** staging fails with `invalid_evidence_file` and the provider receives no image.

### Requirement: Status reads never change the guest

Each provider's display status read SHALL reach that provider's credential process through a status-only endpoint that accepts only the authenticated paired worker, needs no management key and offers no mutating action. The dialog's Codex status command is not this read. A timed-out read SHALL be abandoned on both sides. A provider whose service is missing, older, busy or times out SHALL read as unknown, independently of the other, never as signed out.

#### Scenario: Older guest

- **GIVEN** a paired guest image without the status capability
- **WHEN** the server reads provider status
- **THEN** it reports the status as unknown with the reason, and changes nothing on the guest

#### Scenario: Reading leaves sign-in untouched

- **GIVEN** a Codex device sign-in that has expired but not been cancelled
- **WHEN** the server reads provider status
- **THEN** it reports the sign-in state without cancelling, completing or otherwise changing the login

#### Scenario: Before any turn

- **GIVEN** a paired VM that has run no turns, with a Codex sign-in pending
- **WHEN** the server reads provider status
- **THEN** it reports whether Codex has a committed account, without the pending sign-in, and Claude's token as stored or not

#### Scenario: Older image after an upgrade

- **GIVEN** a guest credential store written by a guest image from before versioned stores
- **WHEN** the current image opens it
- **THEN** it neither imports nor rebuilds the older layout; the provider reads as not signed in until the operator signs in again, and no save time is shown

#### Scenario: Not reachable from the browser

- **GIVEN** the browser, or any other caller that is not the authenticated paired worker
- **WHEN** it sends a request to a status-only path
- **THEN** it is refused, and only the authenticated paired worker reaches the status endpoints

#### Scenario: One provider times out

- **GIVEN** a deployment running both providers, where Codex's credential process doesn't answer
- **WHEN** the server reads provider status
- **THEN** Claude's status is reported, Codex reads as unknown because it timed out, and the abandoned Codex request's own work stops on the guest; only a background Codex check keeps running, until its own timeout
