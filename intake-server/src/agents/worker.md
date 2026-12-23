# Running agent workers

**Purpose** — Configure an authorised provider worker and trace its paired guest.

**Include** — Rules for private roles, VM admission, per-turn isolation limits and evidence transport.

**Exclude** — Read [runtime authority](ARCHITECTURE.md) for supervisor recovery and [Processing](../processing/ARCHITECTURE.md) for input and job ownership.

Before starting a worker, verify the [session profile](../processing/sessions/session-policy.ts) and authority to use that account. For the shared VM follow [development setup](../../../docs/development-vm.md) or [deployment](../../../tooling/deployment/README.md).
The stage profile uses `shared-vm-agent/4` and version 7 inputs. The plain VM route and host worker use different tool policies.

## Host configuration

Provision a separate runner role with `grantProcessing(..., 'runner')`, and a scheduler role on the owned local PostgreSQL database.
Apply reviewed migrations explicitly. The API role receives settings write/session insert access; the runner can read settings and update only session progress metadata.
Neither role can rewrite a sealed native selection.

Set the following on the separate worker; do not load the original inventory environment file:

- `INTAKE_PROCESSING_PROFILE` on both web and worker: `native-agent/3` for [stage sessions](stages.md#the-host-stage-profile-native-agent3) (version 7 inputs, no web access), or `native-agent/2` for version 6 inputs.
- Matching actor, target, target-context and Processing channel-secret configuration.
- `INTAKE_AGENT_DATABASE_URL` and `INTAKE_AGENT_SCHEDULER_DATABASE_URL`, both explicit local databases.
- `INTAKE_AGENT_WRITER_DATABASE_URL`: an `agent_writer` login for the Examine lead session's lot-forming tools, which refuse with `tool_not_allowed` without it.
  Optional under `native-agent/2`. Under `native-agent/3` the worker also queues leads and groups lots with it, so no lot session starts without it.
- `INTAKE_AGENT_STATE_ROOT`, an absolute, private directory owned by the worker user. Session directories are retained.
- Optional `INTAKE_CODEX_EXECUTABLE` and `INTAKE_CLAUDE_EXECUTABLE`; defaults are `codex` and `claude` on the worker PATH.
- Optional `INTAKE_BLOB_ROOT` for authorized image content; absent storage is explicitly unavailable evidence.
- For the image tools stage sessions use, `INTAKE_MEDIA_DECODER_IMAGE`, the pinned decoder image, with `INTAKE_MEDIA_DISPATCH_SOCKET`, the [media dispatcher](../../../tooling/deployment/host-runner-media.compose.yaml)'s socket.
  `pnpm dev` sets `INTAKE_MEDIA_LOCAL_DECODER_OWNER=shared` in place of the socket. Without the image and one of these, or without `INTAKE_BLOB_ROOT`, those tools refuse as `tool_unavailable` and an Images session can't inspect or preview its crops.
- `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` only for the selected API-key route. API-key variables are omitted from subscription child environments.

For Codex subscription, create the private `codex` directory beneath the state root and run `CODEX_HOME="$INTAKE_AGENT_STATE_ROOT/codex" codex login` as the worker user.
Keep that dedicated home free of configuration, hooks, plugins and skills; preflight refuses them. For Claude subscription, use `claude auth login` as the host worker user.
Never export or copy subscription tokens.

Start the worker from `intake-server/` with `node --import tsx src/agents/session/session-worker-main.ts`, as `tooling/deployment/host-runner.compose.yaml` does, then save a provider/authentication/model default in Agent settings.
A host session receives photos inline within one run budget, so an Examine of many photos can end in `capacity_reached` where the VM's file delivery would not.
Start work explicitly from a batch's Processing controls. Keep worker and web supervision separate. Stopping either process is not an inventory rollback.

## Shared VM session driver

The opt-in `shared-vm-agent/1` profile seals the provider, authentication route and model in a v6 input. The session coordinator owns the queue, slot and MCP capability.
Its VM driver accepts a guest-initiated TLS 1.3 connection on loopback with a dedicated pairing CA and a verified peer identity.
The one-turn guest container runs on its own VM Docker engine. The relay transports TLS bytes over Lima stdio. The paired guest mounts its session directory and pairing identity from the guest filesystem.
A plain provider guest also mounts the selected credential and provider egress socket. For tool turns the worker receives those mounts and the paired supervisor keeps the journal.
The supervisor forwards the validated route, version and run identity; the worker checks all three against the keeper's startup binding before creating a session directory or starting the provider.
Only the provider container mounts the selected API key, read-only. Key session directories are separate by provider and role and persist across key rotation.
Probes mount the keeper’s removal records read-only. Key probes and missing-key greetings run without a credential or provider sidecar.

Each relay carries up to `INTAKE_VM_RELAY_TURNS` turn connections at once (1–8, default 8, the most slots a session limit can set), and starts guests only on demand (`lane-offers.ts`).
A lane connects and writes `bench-lane/2 <claude|codex> <subscription|api_key> <tools|plain>` (or `bench-lane/2 none none plain`), with no guest yet; the coordinator listens with a TCP server that hands a connection starting with a TLS handshake record (`0x16`: a status, catalogue or credential command connection) to its TLS server unchanged, keeps a valid offer line (64 bytes, within 5 s, at most 8 offers) and closes anything else.
An older relay's offer, one with an earlier `bench-lane/` version by the same rule as the guest services (`guest-services.ts`), is refused and logged once per route as `vm_lane_outdated`. A turn or probe registers as a waiter with its selector (`lane-binding.ts`): `default`, or the version the worker read as in use (`credentialVersion`) for a turn, and `probe` for a probe.
On each 100 ms poll the coordinator writes `go <selector>` on one offer of the route for a waiter that has no guest starting (and, on any route, not within 30 s of a guest that closed before it was admitted, the time its relay may take to remove a guest still starting on the shared VM; the relay confirms nothing, so this is a time bound).
The relay then starts the guest on that connection and offers its next lane. Only a guest started from an offer is a turn peer: it must greet with a `lane` naming the start line's selector, the offer's route, the keeper's `run_id`, the version mounted and whether it was missing, consistent with the selector; one that connects without an offer, greets without a lane (an older guest image, also logged as outdated) or names another lane is refused.
The guest serves only the waiter it was started for: a waiter that leaves closes its starting guest, setting the hold below at that moment rather than when the close arrives, and any admitted guest of its own not yet used.
A turn whose guest reports its credential missing (a deleted or retired version, or no default) closes it and fails with `agent_login_required` before recording anything; the retried attempt reads the version in use again.
The turn's command carries `credential: { route, version_id, run_id }` from the greeting, recorded with the command before it is sent, and the guest refuses a command whose credential isn't exactly its own before it writes anything.
A probe's guest mounts no credential and gets the keeper's removal records read-only, so it can check any recorded command of its route, after a credential rotation, deletion or sign-out too: it reads the run's removal record and then the journal, so a matching terminal result received in time settles the turn as recorded.
A removal record with an absent or incomplete journal confirms interruption with the worker gone (`agent_process_failed`).
A journal read error can hide a result and leaves the reap pending even with a removal record. A live coordinator retries a dropped journal probe within a single 45-second budget and leaves an unanswered check pending for the existing interruption path.
After an intake worker restart, only removal is checked and the session interruption rule applies. A removal check accepts that record from any probe guest; a command recorded before commands named their run still needs a tool supervisor's digest-bound `.reaped` receipt.
A journal check after a lost connection gets 45 s across all probes and ends when the bridge closes. If a probe disconnects before greeting, the 30 s relay cleanup hold consumes that same budget.
A replacement starts only if time remains after the hold, otherwise the reap stays pending. The guest still writes `bench-turn-claimed` (`turns/turn-claimed.ts`) to its standard error on its first packet; the relay keeps it out of its log and uses it only to space out a lane that ended unused.
The coordinator admits `2 * MAX_SESSION_SLOTS` turn connections, apart from status, catalogue and credential command ones (`shared-vm/bridge/limits.ts` holds every allowance). A turn waits up to 45 s for an idle connection of its route (15 s without the tool worker).
If one of the route's connections or offers was open during the wait, all connections busy, the driver throws `SessionCapacityUnavailable` before recording anything (unless a guest started for the route during the wait failed or was still starting at its end, with none of the route's guests admitted meanwhile and none busy: such a relay can't run turns now, and the turn fails as an absent relay does), and the runner puts the session back to `queued` with the turn count it had before the claim and at the back of the queue, no diagnostic, its capability revoked and its slot released, in the fenced settlement; the wake sweep starts it again, at most once a minute.
Recording the turn's child refuses (`TurnAttemptNotRunning`) once its attempt is no longer its job's current running one, which the runner settles as the cancellation, and a republished identity replaces a first turn that has recorded no child and reported no provider session, as it does a queued one.
If none was open, a subscription turn without tools fails with `agent_login_required`, and any other turn, a tool turn included, with `agent_vm_unavailable` (the agent VM had no connection for the provider).
A claimed connection that has closed by the time the turn's command is recorded fails with `agent_vm_unavailable` on any route, a subscription one included, before anything is sent.

The VM's size bounds its turns (`turns/turn-capacity.ts`). Each turn greeting carries `memoryBytes`, the VM's `MemTotal` as the paired supervisor reads it (`guest-memory.ts`); the coordinator keeps the latest report between 256 MiB and 1 TiB, and `turnCapacity()` is `max(1, floor((memory − 768 MiB) / 960 MiB))`: 768 MiB for Docker and the always-on guest containers, 960 MiB for a tool turn's container ceilings.
With no report yet, or from an older guest, it is 1. The session worker passes it to the runner, and the slot claim uses the smaller of Sessions at once and it, so a session past it stays queued without a slot.
The coordinator logs `vm_turn_capacity` when it changes.

One turn at a time starts on the VM (`startup-gate.ts`): the driver enters a FIFO gate before it asks for a connection and leaves it at the guest's first `provider`, `sentEffort` or synthetic `started` frame, when the turn ends, or after 120 s.
MCP and progress frames come during admission and don't release it. A turn that waits 180 s for the gate, or is still waiting for the gate or a connection when the bridge closes, throws `SessionCapacityUnavailable` and is requeued as above; cancellation ends the wait.
Probes don't take the gate.

The coordinator logs four timing events, each a record of its log with a monotonic `at_ms` (`turns/turn-timing.ts`). `vm_turn_acquiring` marks a turn starting to look for a connection, under a sample ID of its own, so a requeued turn's retry is a new sample.
`vm_turn_admitted` is logged once per sample, at the provider's first validated frame (`provider`, `sentEffort` or synthetic `started`), never for a gate release on failure, timeout or cleanup.
It names the route, the peer, whether that peer was already idle when the sample began, and who started its guest. Since each guest serves only the waiter it was started for, that is always this sample and the peer was never idle; the other values (`another_attempt`, `probe`, `older_relay`) are no longer produced.
`vm_guest_go` marks the coordinator writing a start line on an offer and `vm_guest_greeted` that guest's validated greeting.
Both carry a launch ID assigned at `go`, the peer, and whether a turn (with its sample ID) or a probe asked. The launch rides from the offer through the TLS greeting to the claim and is dropped when its connection closes; it never changes a lane or gate decision.
Join a turn's cold start to its admission by launch ID, not by peer, since a peer address is reused once its connection closes.

Every guest process runs from a bundle, not from TypeScript source. The runner image's `guest-build` stage runs `intake-server/scripts/build-guest.cjs`, which bundles `guest-main`, `tool-worker`, `credential-main` and `catalog-main` with esbuild into `dist/guest/*.mjs` with linked source maps.
Workspace packages, `#/*` and relative imports are bundled; third-party packages stay external and must resolve from `dist/guest`, or the build fails, as it does when an output still imports a TypeScript path.
Each launcher starts `node --no-experimental-strip-types --enable-source-maps dist/guest/<entry>.mjs`, so a leftover TypeScript load fails the guest instead of running slowly, and stack traces map back to `src`.
The guest therefore no longer runs the exact files in `src`; the qualification matrix in the deployment README runs every entry point on the real image.

No guest bundle loads the database layer: none imports `pg` or `drizzle-orm`, or is built from any file under `src/db/`.
The guest's turn code takes `nativeDriver` from `session/turn/turn-runtime.ts`, the media manifest decoder from `media/input-manifest.ts` and `sha256`/`verifyBytes` from `src/digest.ts`, none of which imports database code.
`tests/agents/guest-bundle-imports.functional.test.ts` builds each entry and fails if a database import comes back.

The provider gets a per-turn loopback MCP proxy in the guest. The coordinator fixes its destination to the host session tool service and attaches the attempt capability.
Each host operation revalidates its scope. Native adapters retain their current restricted tool policy. A lost transport after dispatch reports an uncertain reap and retains the slot until a later check confirms the removal receipt.
Closing the bridge ends any wait for a removal proof. Completed guest journals prevent a duplicate execution of identical command bytes.
Automatic reconciliation of an uncertain launch, larger evidence transfers, public egress and managed subscriptions are open parts of the OpenSpec change.

The personal Claude subscription relay advertises its route during the paired TLS handshake. The coordinator selects it only for sealed shared-VM Claude subscription turns.
The guest reads the current credential on launch, injects it into the Claude process and uses a loopback proxy backed by the guest Anthropic-only egress socket.
The Claude credential process owns the private token versions, which only paired credential commands change. The intake API passes a token being checked through to the guest, keeping only its SHA-256 in the command's receipt and never logging or echoing it; DBOS and application backup jobs never handle it.
See the [deployment guide](../../../tooling/deployment/credentials.md#personal-claude-subscription).

The Codex management container drives the pinned app-server's account RPCs. Management API checks and catalogue reads have their own bounded DNS resolver, so a stalled key lookup cannot consume a subscription lookup slot.
Pending sign-ins use a staging directory in private guest storage. Only a matching successful completion followed by a ChatGPT account read can make that directory a held version, and it never becomes the default: a page save puts it in use.
One login is pending at a time. A held sign-in's start from the database that owns the pending held login cancels it and starts another (`replaceLogin` in `shared-vm/credentials/codex-login.ts`), so a cancel its dialog never delivered cannot block the next sign-in; a late poll or cancel naming the replaced login answers `expired` and leaves the new one.
A start from another database is refused while that login is live. Once that login has run out, the start cancels and abandons it and starts nothing; when that clean-up succeeds it is answered `codex_sign_in_expired`, and the next start begins a login.
A sign-in stages its own home, so a running Codex subscription turn keeps the version it resolved. To delete a version the guest first asks the turn keeper to retire it, which the keeper refuses (`in_use`) while a turn runs on it; once retired the version is logged out and removed, and the keeper then releases the retirement (`CodexAccount.deleteVersion` in `shared-vm/credentials/codex-login.ts`).
A credential process whose versions store holds a `sign_out` or `remove_replaced` change, which only earlier builds recorded, stops at start with `version_store_unfinished_change` in its `process_stopped` record and writes no ready file (`decodePending` in `shared-vm/credentials/credential-versions.ts`).
These turns receive the managed Codex home and a provider-specific outbound proxy. The general relay and Claude relay have neither mount.

## Native tools in the shared VM

The sealed `shared-vm-agent/4` profile selects a tool-capable paired supervisor and a separate provider container inside the same guest kernel.
The coordinator matches both the provider route and the tool profile during dispatch. The supervisor owns the TLS identity and turn journal.
A per-turn Unix socket carries the opening and scoped application tool requests into the worker; the coordinator supplies the MCP URL and attempt capability.
Disconnect closes the worker transport and the guest launcher removes the turn containers.

The worker has loopback networking, a read-only root, no Linux capabilities, and guest-only workspace, selected provider and egress mounts.
The single operator trusts sessions sharing this workspace and the selected provider account. Shell access inside a worker includes that account's process and mounted state.
The app database, pairing identity and container engine are outside its mount namespace. The provider, `curl` and `WebFetch` reach the network only through the turn's egress proxy, which applies the turn's sealed web policy and protected hosts.
See the deployment README for network policy and qualification.

A Claude turn's `~/.claude` is a tmpfs that ends with its container. Before the CLI starts, `claude-transcripts.ts` links `~/.claude/projects` to `claude-projects` beneath the guest's state root (`/home/node/sessions/provider`), which the guest keeps between turns, so the next turn's `--resume` finds the transcript.
A resumed Claude CLI that stops before init makes the turn `resume_unavailable` (`cliEndedBeforeInit`), on the host as in the VM.
Claude Code 2.1.319 stops there when it has no transcript for the session: it sends a result frame during admission and exits, so the turn sees that frame, the exit or a closed input.
A memory kill keeps its own cause.

## VM evidence representation

The development launcher and standalone relay pass `INTAKE_VM_EVIDENCE_DELIVERY` (`file` by default, or `inline`) into tool-capable guest workers.
`evidence/stage-evidence.ts` owns verification, the private file and the returned representation. File mode omits the image block and tells the provider to open `local_file.path`, fetch again on later turns, and cite the source metadata.
The same text, and the text for image-tool pictures and ask previews, tells it to look at the file rather than load it into a script or image library, since the worker's memory is limited, and to zoom or crop with `fetch_evidence` regions or `inspect_region`.
`turns/native-turn.ts` owns cleanup when the turn ends. The session coordinator reads the same delivery mode. File delivery does not apply the 8 MiB run budget; inline delivery does.
Per-image preview bounds and the 12 MiB evidence frame stay, except that `INTAKE_VM_EVIDENCE_IMAGE=original` lifts the frame limit for evidence replies (`frames.ts`).
Authorization and photo-view recording remain in the coordinator's tool path. The paired guest acknowledges a coordinator-issued, turn-scoped receipt after writing the response.
Only that acknowledgement records the release of the fetch's view, which a citation of it needs; a receipt for a reply that names no view is refused.
Deploy the coordinator, supervisor and tool worker together.
