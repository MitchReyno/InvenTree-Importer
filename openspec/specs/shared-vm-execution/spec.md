# shared-vm-execution Specification

## Purpose

Provide portable single-operator VM execution and credential management for concurrent Bench Intake research sessions.

## Requirements

### Requirement: Portable shared VM deployment

A personal deployment SHALL run its trusted services in host Compose and multiple concurrent provider processes in one persistent Linux VM using a distinct Docker engine. Both target hosts SHALL run identical release digests for each ARM64 application and guest image. Persistent data SHALL survive container replacement.

#### Scenario: Upgrade on either machine

- **WHEN** an operator replaces compatible images on the M1 or Pi 5
- **THEN** persisted evidence, session provenance and provider authentication remain usable, and startup reports unavailable infrastructure without modifying retained inventory.

#### Scenario: Deploy on both hosts

- **WHEN** the release is installed on a qualified M1 Mac and 64-bit Raspberry Pi OS on Pi 5
- **THEN** both run the same app and agent digests, and concurrent sessions on either installation share its one guest kernel.

#### Scenario: Missing virtualization or incompatible release

- **WHEN** KVM is unavailable on the Pi or app and runner protocol versions are incompatible
- **THEN** readiness identifies the failure and no session is dispatched to a host CLI.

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

### Requirement: Fenced execution lifecycle

Dispatch SHALL be idempotent for an exact attempt and turn. Logical cancellation, lost contact and timeout SHALL preserve the slot until termination is confirmed. Resume SHALL bind to the original session lineage and its sealed identity.

#### Scenario: Connection lost after launch

- **WHEN** the bridge disconnects after process creation and later reconnects
- **THEN** the coordinator reconciles the original execution, avoids duplicate inference and leaves sibling sessions running when cancelling the requested turn.

#### Scenario: Concurrent cancellation and resume

- **WHEN** two sessions run and one is cancelled with a browser subprocess active
- **THEN** its processes are confirmed ended before releasing its slot, its capability is revoked, and the other session continues. A waiting session can resume its own conversation and workspace after a runner container replacement.

#### Scenario: Lost dispatch acknowledgement

- **WHEN** the coordinator reconnects after an acknowledged or possibly started launch
- **THEN** it reconciles the original execution and never automatically repeats an uncertain provider turn; missing trustworthy termination evidence retains the existing interruption workflow.

### Requirement: Personal Claude subscription token

Only an authorized Settings command SHALL be able to set, replace and remove a masked write-only CLAUDE_CODE_OAUTH_TOKEN in Agent Settings. Reads SHALL expose configuration status only. The credential SHALL be stored privately in the VM and supplied exclusively to Claude subscription execution. Secret material SHALL be excluded from persistent application state, telemetry, error echoes, image layers and client storage.

#### Scenario: Replace or remove a credential

- **WHEN** a revision-checked credential operation is acknowledged by the paired runner
- **THEN** future eligible launches use the new state, the field clears, and stale edits fail without changing the secret

#### Scenario: Guest unavailable

- **WHEN** the operator submits a token while the paired runner is unreachable
- **THEN** settings report a retryable failure without persisting the payload for later delivery or claiming success

#### Scenario: Save and reopen

- **WHEN** an authorized operator explicitly saves a token through the intake API
- **THEN** the input clears after acknowledgement, reopening shows "Token saved", and the value is absent from read responses, browser persistence, events, logs, traces, app databases, backups and images

#### Scenario: Replace or remove safely

- **WHEN** the operator replaces or removes the current credential
- **THEN** future Claude subscription launches use the new state, independent Codex and API-key routes receive no token, and removal prevents new token-backed sessions until reconfigured

#### Scenario: Management refusal

- **WHEN** the VM is offline, the command is not an authorized Settings command, or the write has a stale revision
- **THEN** the operation cannot report a successful write, never queues plaintext for later delivery, and reveals no token

#### Scenario: Expired token

- **WHEN** Claude rejects the supplied credential
- **THEN** the session reports login required with a bounded diagnostic and incurs no automatic retry or switch to API billing

### Requirement: ChatGPT sign-in for the runner

Agent Settings SHALL support a runner-owned Codex device-code sign-in through the intake API. The operator SHALL see the verification URL and temporary user code, polling or receiving status until completion, expiry, cancellation or the sign-in dialog closing. Closing the dialog SHALL first make one final poll through the intake API, which completes a login already approved, then cancel a login still pending, so none is left for the read-only status to report as signing in indefinitely. Browser and application storage SHALL receive no provider access or refresh token.

#### Scenario: Approve from a different device

- **WHEN** the operator starts sign-in for the Pi worker and approves the displayed code on a phone
- **THEN** the matching guest confirms its ChatGPT account and stores the login privately for subsequent Codex sessions without requiring a phone-to-VM loopback callback

#### Scenario: Denied, expired or stale attempt

- **WHEN** a sign-in is denied, expires, is cancelled or reports completion for a superseded login ID
- **THEN** it cannot mark the selected worker connected or trigger inference or a billing fallback

#### Scenario: Closing the dialog mid-sign-in

- **GIVEN** a Codex device sign-in in progress in its dialog
- **WHEN** the operator closes the dialog
- **THEN** one final poll runs through the intake API, an approved login is completed, a login still pending is cancelled, and the card then reads the result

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

### Requirement: Host sessions keep no built-in tools

Sessions run directly on the host (`native-agent/*`) SHALL keep no built-in tools and no web search. A VM conversation admitted under an earlier tool surface SHALL NOT be resumed under this one.

#### Scenario: Host session

- **GIVEN** a `native-agent/2` session
- **WHEN** admission runs
- **THEN** its effective config must have web search disabled and no built-in tools, or the session is refused

#### Scenario: Resuming a conversation from the old tool surface

- **GIVEN** a VM conversation admitted before this tool surface
- **WHEN** a turn tries to resume it
- **THEN** the resume is unavailable and the session starts a new conversation

### Requirement: Egress applies the sealed web setting

Each tool turn SHALL apply the public web setting sealed in its attempt. The paired supervisor SHALL hand that setting and the turn's protected hosts to the egress proxy before the provider starts, through a channel the tool worker can't write. Until it does, the proxy SHALL allow only the provider's hosts. An attempt sealed without the setting SHALL run with it off.

#### Scenario: Policy not delivered

- **GIVEN** a tool turn whose supervisor hasn't handed over the policy
- **WHEN** the agent asks for a public host
- **THEN** it is refused, and the provider's own hosts are still allowed

#### Scenario: Worker tries to change the policy

- **GIVEN** a turn sealed with public web access off
- **WHEN** the agent writes to any path it can reach, trying to turn it on
- **THEN** the proxy keeps refusing public hosts

### Requirement: Public destination checks

With public web access on, the proxy SHALL allow a `CONNECT` only to port 443 of a lowercase DNS name with an alphabetic final label and no private suffix (`.localhost`, `.internal`, `.local`, `.lan`, `.arpa`, `.onion`, `.test`, `.invalid`). Every DNS answer SHALL be a public unicast address, and the proxy SHALL connect to one it checked. Refusals SHALL name their reason: `destination_refused`, `protected_destination`, `not_public`, `resolution_failed` or `too_many_connections`.

#### Scenario: Public datasheet

- **GIVEN** a turn sealed with public web access on
- **WHEN** the agent runs `curl https://www.ti.com/lit/ds/symlink/lm358.pdf`
- **THEN** the proxy allows the connection to a checked public address and the PDF bytes reach the agent unchanged

#### Scenario: Private answer

- **GIVEN** public web access on, and a host whose DNS answers include a private address
- **WHEN** the agent connects to it
- **THEN** the proxy refuses with `not_public` and opens no upstream connection

#### Scenario: Redirect to a private address

- **GIVEN** public web access on
- **WHEN** a public page redirects to a host that resolves to a tailnet address
- **THEN** the second `CONNECT` is refused with `not_public`

#### Scenario: Port other than 443

- **GIVEN** public web access on
- **WHEN** the agent asks the proxy for `CONNECT example.com:22`
- **THEN** it is refused with `destination_refused`

#### Scenario: More than one reason applies

- **GIVEN** a request that more than one refusal reason applies to at the same moment, such as a failed protected lookup and a full tunnel cap
- **WHEN** the proxy refuses it
- **THEN** the refusal names any one of those reasons, and the request is still refused

### Requirement: Public tunnels are bounded

Each turn's egress SHALL allow at most 32 public tunnels at once, refusing more with `too_many_connections`, and SHALL close a public tunnel that carries no data in either direction for two minutes. Provider tunnels SHALL count toward neither limit; they have a separate bound of 64 open at once. DNS work SHALL have a deadline, so public traffic can't hold up the provider.

#### Scenario: Public tunnels at the cap

- **GIVEN** a turn with 32 public tunnels open
- **WHEN** the agent opens another public tunnel and then a provider tunnel
- **THEN** the public one is refused with `too_many_connections` and the provider one connects

#### Scenario: Idle public tunnel

- **GIVEN** a public tunnel that has carried no data either way for two minutes
- **WHEN** the egress checks it
- **THEN** it closes, while a tunnel still receiving a download stays open

### Requirement: Protected destinations come from the deployment

The coordinator SHALL work out each turn's protected hosts from the deployment's configuration, with no operator setting: the host of each InvenTree origin the app reads or writes, and of the origin the app is served under. An entry MAY be a DNS name or a public IP address. The proxy SHALL refuse a protected name, its subdomains, and any host resolving to a protected address, with `protected_destination`.

#### Scenario: Public InvenTree host

- **GIVEN** `INTAKE_INVENTREE_URL=https://inventory.example.com` resolving to a public address
- **WHEN** the agent connects to `inventory.example.com`, a subdomain of it, or another name sharing its address
- **THEN** the proxy refuses with `protected_destination`

#### Scenario: InvenTree configured by public address

- **GIVEN** the app reads InvenTree at `https://1.1.1.1`
- **WHEN** the agent connects to a public DNS name that resolves to `1.1.1.1`
- **THEN** the proxy refuses with `protected_destination`

#### Scenario: Inventory origin with a trailing dot

- **GIVEN** the app reads InvenTree at `https://inventory.example.com.`
- **WHEN** the turn's protected hosts are worked out
- **THEN** `inventory.example.com` is protected, and the agent can't reach it or a public alias of its address

#### Scenario: Protected origin that can't be represented

- **GIVEN** a configured origin whose host still isn't a DNS name or IP literal after being put in standard form
- **WHEN** the agent worker starts its VM bridge
- **THEN** it refuses with `session_agent_configuration_required`, and no turn is dispatched

#### Scenario: Private-suffix inventory name with a public address

- **GIVEN** the app reads InvenTree at `https://inventory.internal`, which resolves in the guest to a public address
- **WHEN** the agent connects to a public DNS name that resolves to that address
- **THEN** the proxy refuses with `protected_destination`

#### Scenario: App served on the tailnet

- **GIVEN** `pnpm dev` with `INTAKE_DEV_TAILSCALE` on and a tailnet name that resolves publicly
- **WHEN** a VM tool turn starts
- **THEN** that name is among the turn's protected hosts, while the agent worker's own app origin stays loopback

#### Scenario: Origin settings missing for the agent worker

- **GIVEN** VM tool sessions whose agent worker didn't receive the list of protected origins
- **WHEN** the worker starts its VM bridge
- **THEN** it refuses with `session_agent_configuration_required`, and no turn is dispatched

### Requirement: Protected names that don't resolve publicly

A protected name that resolves only to non-public addresses SHALL be skipped, because the public-address check already refuses them. If a remaining protected name doesn't resolve, the proxy SHALL refuse every public host for that turn with `resolution_failed`, while still allowing the provider's hosts.

#### Scenario: Local and tailnet names

- **GIVEN** the app at `http://127.0.0.1:4330` and a tailnet name resolving to `100.64.0.0/10`
- **WHEN** the turn's protected hosts are worked out
- **THEN** neither name blocks public access; a connection to the app's IP literal is refused as `destination_refused`, and one to the tailnet name as `not_public`

#### Scenario: Protected name lookup fails

- **GIVEN** a public protected name whose lookup fails in the guest
- **WHEN** the agent connects to any public host
- **THEN** the proxy refuses with `resolution_failed` and the provider connection keeps working

### Requirement: No separate document reader

The guest SHALL NOT run a long-lived document reader or provide `bench-web`. A tool turn SHALL NOT require a reader socket.

#### Scenario: Fresh guest without a reader

- **GIVEN** a provisioned guest where no reader has ever been started
- **WHEN** a tool turn starts
- **THEN** it runs, and web access depends only on the sealed setting

### Requirement: Guest-staged evidence matches the delivered image

The guest SHALL stage the image a fetch_evidence delivery carries, and record that image's own SHA-256, size and dimensions with it. A staged image whose bytes don't match the delivery's stated digest SHALL be refused before the provider sees it. The cited source reference SHALL remain the original version. On a compatible bridge, the guest SHALL stage a legacy-format reply under the earlier digest rules.

#### Scenario: Script crops a bounded delivery

- **GIVEN** a VM session that fetched a 6144 × 8160 photo, delivered at 1940 × 2576
- **WHEN** a guest script reads the staged local file
- **THEN** the file is the 1940 × 2576 image, its recorded digest matches its bytes, and the scale needed to map back to page-preview pixels is in the result.

#### Scenario: Tampered delivery

- **GIVEN** a delivery whose image bytes don't match its stated delivered digest
- **WHEN** the guest stages it
- **THEN** staging fails with `invalid_evidence_file` and the provider receives no image.

### Requirement: Guest-reported provider error

A guest turn that ends with a provider error SHALL send the provider's error kind, result type and HTTP status with its failure outcome, using the same fixed list as the session failure. In a tool session the provider runs in the tool worker, which passes the error to its supervisor; the supervisor and the host each accept only listed values. A turn settled from the guest journal after a lost connection SHALL settle with its outcome alone.

#### Scenario: Failed provider turn in the guest

- **GIVEN** a VM turn whose Claude result fails with the error kind `invalid_request`
- **WHEN** the guest sends its failure outcome
- **THEN** the host retains `agent_turn_failed` with that provider error kind.

#### Scenario: Unlisted value from the guest

- **GIVEN** a guest frame whose provider error kind is not on the fixed list
- **WHEN** the host settles the turn
- **THEN** the failure is retained with the provider error kind `unknown`.

#### Scenario: Settled from the journal

- **GIVEN** a turn whose connection was lost and whose outcome is read back from the guest journal
- **WHEN** the host settles it
- **THEN** it settles with the journaled outcome and no provider error, as before.

### Requirement: Tool workers negotiate evidence release confirmation

Before dispatching a tool-capable VM turn, the coordinator and guest SHALL negotiate support for confirming release of evidence to the provider. Either peer SHALL refuse dispatch if its counterpart lacks support. Both delivery modes SHALL grant new citation authority only after a matching confirmation on the active turn channel.

#### Scenario: Mixed bridge versions

- **GIVEN** one peer lacks support for release confirmation
- **WHEN** the other peer negotiates a tool-capable VM turn
- **THEN** the provider turn does not start, for either inline or file delivery.

#### Scenario: A compatible bridge carries legacy-format evidence

- **GIVEN** both peers negotiated release confirmation
- **WHEN** the producing coordinator explicitly identifies its response format as legacy and the guest receives a legacy preview without a rendition digest
- **THEN** it stages the preview under the earlier digest rules and confirms only after writing the provider-facing response.

#### Scenario: Missing rendition metadata cannot downgrade a current image

- **GIVEN** the coordinator producing a current-format image labels the private delivery envelope as current using its producer version
- **WHEN** the rendition metadata is missing or malformed, even if page metadata is present
- **THEN** the guest refuses the delivery before exposing the image or confirming release.
- **AND** an image envelope with a missing or unknown format label is refused.

### Requirement: Relays carry concurrent turns

A provider's relay SHALL carry up to its turn capacity (`INTAKE_VM_RELAY_TURNS`, 1–8, default 8) of turn connections at once. A current relay SHALL keep that capacity as open offers and launched lanes, and SHALL NOT keep a ready guest while idle. An older relay whose connection starts with TLS SHALL still be admitted with its ready lane. The coordinator SHALL admit every relay's turns at full capacity, apart from status and catalogue connections.

#### Scenario: Two turns for one provider

- **GIVEN** a session limit of 2 and one tool-capable Claude relay
- **WHEN** two Claude sessions start turns at about the same time
- **THEN** both turns run at once on separate guest connections, and neither fails

#### Scenario: Idle relay

- **GIVEN** a relay with no turns running
- **WHEN** it has connected
- **THEN** it holds one open offer and no guest containers

#### Scenario: Capacity reached

- **GIVEN** a relay with turn capacity 1 carrying a running turn
- **WHEN** another turn for the same route needs a connection
- **THEN** the relay opens no second connection until the running turn's guest exits

#### Scenario: Older guest image

- **GIVEN** an older relay whose connection starts with TLS and keeps a ready guest
- **WHEN** a turn claims that ready connection
- **THEN** the coordinator admits the connection, and the relay keeps serving as before, with its ready lane

#### Scenario: Relay stopped

- **GIVEN** a relay carrying turns and an open offer
- **WHEN** it receives SIGTERM
- **THEN** it closes every connection, opens no new one and exits once their guests have exited

### Requirement: VM turns fit the agent VM's memory

The paired guest SHALL report the agent VM's total memory in each turn greeting, and the coordinator SHALL derive the VM's turn capacity from the latest report: memory less the always-on allowance, divided by one tool turn's ceilings, at least 1, and 1 before any report. A session SHALL claim a slot only below both Sessions at once and that capacity; past it, it SHALL stay queued and SHALL NOT fail.

#### Scenario: A 2 GiB VM with Sessions at once 2

- **GIVEN** a guest that reports 2 GiB of memory, Sessions at once 2 and one VM turn running
- **WHEN** a second queued VM session tries to start
- **THEN** it claims no slot and stays queued, with no failure, and runs once the first turn has settled

#### Scenario: A 4 GiB VM

- **GIVEN** a guest that reports 4 GiB of memory and Sessions at once 8
- **WHEN** several VM sessions are queued
- **THEN** at most 3 hold slots at once

#### Scenario: No report yet

- **GIVEN** a worker whose coordinator has had no turn greeting
- **WHEN** two VM sessions are queued
- **THEN** one claims a slot, and the other waits until a guest has reported its memory

### Requirement: One provider start at a time per VM

The coordinator SHALL let one VM turn at a time start: from asking for its guest connection until the guest reports the provider admitted the turn (its provider session or sent effort), the turn ended, or a bounded hold passed. Other turns SHALL wait for it in order, within a bound, and SHALL then go back to the queue unchanged. Admitted turns SHALL keep running in parallel. Terminal probes SHALL NOT wait for the gate.

#### Scenario: Two turns started together

- **GIVEN** a VM with capacity for two turns and two sessions that claim slots at the same time
- **WHEN** both turns start
- **THEN** the second turn's command reaches its guest only after the first turn's provider has been admitted, and both turns then run at the same time

#### Scenario: A start that never finishes

- **GIVEN** a turn whose guest never reports its provider admitted
- **WHEN** the hold bound passes
- **THEN** the next waiting turn starts

### Requirement: Relays start guests only on demand

A relay lane SHALL offer itself to the coordinator with a plaintext line naming its route, without starting a guest, and the relay SHALL keep one offer open while below its turn capacity. The coordinator SHALL ask an offer for a guest only while a turn or terminal probe of its route waits with no idle or starting connection; the relay SHALL then start the guest and open its next offer. A connection that starts with TLS (an older relay) SHALL be admitted as before.

#### Scenario: Unclaimed started guest

- **GIVEN** a guest the coordinator asked for whose waiter has gone
- **WHEN** no turn or probe takes its connection within 30 s
- **THEN** the coordinator closes it and the guest's containers are removed

#### Scenario: Full relay

- **GIVEN** a relay at its turn capacity with every lane busy
- **WHEN** a turn of its route waits out its connection wait
- **THEN** the turn goes back to the queue, as for busy connections

#### Scenario: Idle relay

- **GIVEN** a relay with no turns
- **WHEN** it has connected to the coordinator
- **THEN** it holds one open offer and no guest containers

#### Scenario: A turn needs a connection

- **GIVEN** an idle relay with one open offer
- **WHEN** a turn of its route starts
- **THEN** the coordinator asks that offer for a guest, the relay starts one and opens another offer, and the turn runs on the new guest

#### Scenario: Startup reap check

- **GIVEN** a worker starting with a held slot whose VM turn needs a removal proof
- **WHEN** it checks held capacity
- **THEN** it asks a relay of the turn's route for a guest and asks that guest for the proof

### Requirement: Agent VM size

The Lima template SHALL size the development agent VM at 4 CPUs, 4 GiB of memory and a 20 GiB disk. `pnpm vm:setup` SHALL change a stopped existing VM's CPUs and memory to the template's, grow a smaller disk to the template's and keep a larger one, then start it. It SHALL NOT stop a running VM to resize it: it SHALL report the size it found and how to apply the template's, and continue. A rerun on a VM already at the template's size SHALL change nothing.

#### Scenario: Stopped VM at the old size

- **GIVEN** a stopped agent VM with 2 CPUs and 2 GiB
- **WHEN** `pnpm vm:setup` runs
- **THEN** it edits the VM to 4 CPUs and 4 GiB, starts it and reports the change

#### Scenario: Stopped VM with a small disk

- **GIVEN** a stopped agent VM at the template's CPUs and memory with a 12 GiB disk
- **WHEN** `pnpm vm:setup` runs
- **THEN** it grows the disk to 20 GiB and starts the VM; a VM with a 40 GiB disk keeps it

#### Scenario: Running VM at the old size

- **GIVEN** a running agent VM with 2 CPUs and 2 GiB
- **WHEN** `pnpm vm:setup` runs
- **THEN** it leaves the VM running at its size, says to stop it and run setup again to resize, and completes the other steps

### Requirement: Read-only provider sign-in status

The intake server SHALL be able to read each VM provider's sign-in status without the management key: whether a Claude subscription token is stored (with its save time where recorded), and whether Codex has a committed ChatGPT account. Each known state SHALL say when it was checked. The answer SHALL carry no token, account identifier, key or pairing material. A guest that greets with an earlier status protocol SHALL read as outdated, not as signed out.

#### Scenario: Status without the key

- **GIVEN** a paired agent VM with a saved Claude token and Codex signed out
- **WHEN** the server reads provider status
- **THEN** it reports Claude saved with its time, and Codex not signed in, and the response holds no token or account detail.

#### Scenario: VM unreachable

- **GIVEN** the agent VM is stopped or unpaired
- **WHEN** the server reads provider status
- **THEN** it reports the VM as unreachable rather than any provider as signed out.

#### Scenario: Guest image from before the status protocol

- **GIVEN** a guest whose status service greets with an earlier protocol version
- **WHEN** the server reads provider status
- **THEN** it reports the guest as outdated, and no provider as signed out.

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
- **THEN** it reports Codex as signing in, and Claude's token as stored or not

#### Scenario: Older image after an upgrade

- **GIVEN** a guest store that recorded a save time, rolled back to an older guest image which then replaces the token
- **WHEN** the store is opened again by the newer image
- **THEN** it opens, the replaced token works, and no save time is shown, because the recorded time belongs to an older revision

#### Scenario: Not reachable from the browser

- **GIVEN** the browser, or any other caller that is not the authenticated paired worker
- **WHEN** it sends a request to a status-only path
- **THEN** it is refused, and only the authenticated paired worker reaches the status endpoints

#### Scenario: One provider times out

- **GIVEN** a deployment running both providers, where Codex's credential process doesn't answer
- **WHEN** the server reads provider status
- **THEN** Claude's status is reported, Codex reads as unknown because it timed out, and the abandoned Codex request's own work stops on the guest; only a background Codex check keeps running, until its own timeout

### Requirement: Codex status answered from the last check

Codex SHALL answer each read at once from its last completed check, with its time and whether a newer one runs. A read SHALL start one background check, never two at once, when there is no result or the last check ended over the freshness window ago; Check again SHALL start one when none runs and the interval since the last start has passed. While a check runs and none has succeeded, Codex SHALL read as unknown because it is checking, never signed out.

#### Scenario: Codex check slower than the read

- **GIVEN** a signed-in Codex whose account check takes longer than the status read's budget
- **WHEN** the server reads provider status before any check has finished, and again after one has
- **THEN** the first read answers within its budget with Codex checking, and the later read reports Codex signed in with the time it was checked.

#### Scenario: Stale result

- **GIVEN** a Codex result whose last check ended longer ago than the freshness window
- **WHEN** several reads arrive together
- **THEN** each reports that result with its time, and exactly one new check starts.

#### Scenario: Check again

- **GIVEN** a fresh Codex result
- **WHEN** the operator chooses Check again, twice in quick succession
- **THEN** each answer comes at once with the last result marked as refreshing, one new check starts, and the second request within the interval starts none.

### Requirement: Codex checks stop and are forgotten

A background Codex check SHALL stop at its own timeout, its account process killed and reaped. A failed check SHALL keep the previous result with its time, or read as unknown when there is none. A sign-in change (a completed, cancelled or expired login, or a sign-out) SHALL stop a running check rather than wait for it, and SHALL discard the last result so the next read checks again.

#### Scenario: A Codex check times out

- **GIVEN** a Codex account check that never answers
- **WHEN** its timeout passes
- **THEN** its account process is gone, and Codex reads as its previous result with that result's time, or as unknown because it timed out when there was none.

#### Scenario: Sign-in change during a check

- **GIVEN** a Codex check in progress
- **WHEN** the operator signs out
- **THEN** the sign-out runs without waiting for the check, the check's result is never reported, and the next read after signing in again checks afresh.

### Requirement: Model lists read without a provider turn

For a shared-VM profile, the session worker SHALL read each signed-in subscription's model list in the guest, from the pinned CLI with the credentials turns use, sending only the CLI's catalogue requests and no user message. An API-key mode SHALL keep the built-in list, since its key never reaches the guest. The read SHALL be bounded in time and size, and SHALL change no sign-in state.

#### Scenario: Codex with a ChatGPT sign-in

- **GIVEN** Codex signed in with ChatGPT in the guest
- **WHEN** the worker reads Codex's models
- **THEN** the guest answers from app-server `model/list` with each model's name, hidden flag, default effort and accepted efforts, no turn starts and the sign-in is unchanged.

#### Scenario: Claude with a subscription

- **GIVEN** a Claude subscription token saved in the guest
- **WHEN** the worker reads Claude's models
- **THEN** the guest starts the pinned Claude CLI, sends only `initialize`, reads `models[]` with each model's accepted effort levels, and stops it; no user message is sent. A reply that names models, all valid and none by its exact ID, which the pinned CLI gives for a setup token, is recorded as listing no models for this sign-in, and the built-in list is shown; an empty or invalid reply fails as before.

#### Scenario: Claude with an API key

- **GIVEN** Claude set to an API key
- **WHEN** the worker reads Claude's models
- **THEN** on a host profile the read calls Anthropic's models API with the worker's key, and the subscription token is never sent there; in the shared VM, where no API key reaches the guest, no read runs and the built-in list is shown.

#### Scenario: Guest without the catalogue read

- **GIVEN** a guest image older than this change
- **WHEN** the worker asks it for a model list
- **THEN** the read is recorded as unavailable from an outdated guest, and Settings shows the last stored or built-in list.

#### Scenario: Oversized or slow answer

- **GIVEN** a guest answer over the catalogue frame limit, or none within the read's time limit
- **WHEN** the worker reads it
- **THEN** the read fails, the reader process is stopped, and the last good list is kept.

### Requirement: Credential changes go through the paired worker

The intake server SHALL be the only component that asks a guest to change a Claude token or a ChatGPT sign-in. The request SHALL use a command endpoint open only to the authenticated paired worker, not the status endpoint, and it SHALL NOT accept a management key. A stale revision SHALL NOT write. The answer SHALL carry no token. A guest without that endpoint SHALL refuse the change. One dispatch key SHALL reach the guest at most once while the worker process stays up.

#### Scenario: Save at the current revision

- **GIVEN** a paired guest with a Claude token at a known revision
- **WHEN** an authorized command saves a new token with that revision
- **THEN** the guest stores the new token, later launches use it, and the answer names the new revision and contains no token

#### Scenario: Stale revision

- **GIVEN** a Claude token replaced since the command's revision was read
- **WHEN** the save reaches the guest
- **THEN** the guest refuses it, the stored token is unchanged, and the answer is not success

#### Scenario: Answer lost after the guest saved

- **GIVEN** a save the guest stored, whose acknowledgement never reached the server
- **WHEN** the command's deadline passes
- **THEN** the server drops the late reply, does not report success and does not remember the command as saved, the guest keeps the token it already stored, and a following credential read shows that new revision

#### Scenario: Start cleans up an expired attempt

- **GIVEN** a Codex login that has expired and has not yet been cleaned up
- **WHEN** an authorized start reaches the guest
- **THEN** the expired attempt is cleaned up, no new sign-in starts, the answer is not success, and nothing is remembered as a started login

#### Scenario: Same key after the guest was called

- **GIVEN** a mutating command whose guest call has started, and no completed receipt
- **WHEN** the same idempotency key is presented again, including as a new message after the lock was released
- **THEN** the guest is not called again and the answer is not success

#### Scenario: Same status poll again

- **GIVEN** a Codex status poll that can complete or cancel a login
- **WHEN** that same poll is presented again
- **THEN** the guest is not called again, the poll response is not stored, the dispatch key is kept, and the next scheduled poll uses a new key

#### Scenario: Replayed command

- **GIVEN** a credential command the server has already completed
- **WHEN** the same idempotency key is presented again with the same payload
- **THEN** the server returns the remembered outcome, a Claude revision or the Codex state and login id, does not call the guest again, and the remembered record contains no token

#### Scenario: Older guest image

- **GIVEN** a paired guest image without the command endpoint
- **WHEN** the server asks it to save a token
- **THEN** the change is refused, the stored token is unchanged, and the dialog can say the agent VM needs an update

#### Scenario: Not the paired worker

- **GIVEN** a caller that is not the authenticated paired worker
- **WHEN** it sends a credential command
- **THEN** the guest refuses it and changes nothing

#### Scenario: The same command message again

- **GIVEN** a credential command message the worker has already accepted
- **WHEN** that same message is delivered again before it expires
- **THEN** the guest is not called again

#### Scenario: A command already running

- **GIVEN** a Codex command in progress on the command endpoint
- **WHEN** a second command arrives
- **THEN** it is refused as busy, nothing is queued, and the first command is unchanged

### Requirement: No browser-facing credential listener

The guest SHALL NOT serve `/personal-runner/claude` or `/personal-runner/codex`. A request to either path on the guest SHALL NOT be able to save, remove or sign in a credential.

#### Scenario: The old management paths

- **GIVEN** a guest image from this change
- **WHEN** a client requests `/personal-runner/claude` or `/personal-runner/codex` on the guest
- **THEN** no credential changes, and no management listener accepts the request
