# Shared VM dispatch

**Purpose** — Connect the app coordinator to a paired guest and trace turn delivery.

**Include** — Relay setup, admission, keeper behaviour, tool access, lost acknowledgements and evidence transport within one trust domain.

**Exclude** — Check [packaging](README.md) and [matched versions](release.md) first. Use [credentials](credentials.md) for sign-in.

## App-to-guest dispatch

Set `INTAKE_PROCESSING_PROFILE=shared-vm-agent/4` on the API and session coordinator. Set `INTAKE_VM_PAIR`, `INTAKE_VM_PORT` and [`INTAKE_AGENT_PROTECTED_ORIGINS`](#shared-vm-sessions-with-native-tools) on the coordinator.
The pairing directory contains a dedicated installation CA certificate in `ca.pem`, the coordinator certificate in `cert.pem` with DNS SAN `bench-coordinator`, and its private key in `key.pem`.
The guest identity uses the same filenames with SAN `bench-guest`. Keep the CA signing key offline and the private keys readable only by their owners.
The bridge listens on IPv4 loopback inside the coordinator's network namespace.

Build the runner from the compatible ARM64 app and personal tools images. The default target includes the provider CLIs. The controlled-provider target substitutes the two CLI protocols with deterministic executables for offline qualification.

```sh
docker build --build-arg APP_IMAGE="$INTAKE_APP_IMAGE" \
  --build-arg PERSONAL_TOOLS_IMAGE="$INTAKE_GUEST_IMAGE" \
  -f tooling/deployment/images/runner.Dockerfile --target controlled-provider \
  -t bench-intake-runner:controlled .
docker save bench-intake-runner:controlled | limactl shell --workdir=/ "$vm" sudo docker load
tooling/deployment/tests/dispatch/smoke.sh "$vm" bench-intake-runner:controlled
```

Smoke refuses to run until the VM's [turn keeper](#turn-keeper) is installed and open. `pnpm vm:setup` does both on the managed VM. On a fresh dedicated VM, install it once with the loaded image, then open it:

```sh
digest=$(limactl shell --workdir=/ "$vm" sudo docker image inspect --format '{{.Id}}' bench-intake-runner:controlled | cut -d: -f2)
marker=$(cat tooling/deployment/keeper/* | shasum -a 256 | cut -d' ' -f1)
tooling/deployment/bridge/turn-keeper.sh "$vm" /var/tmp/bench-qualification bench-intake-runner:controlled "$digest" "$marker"
limactl shell --workdir=/ "$vm" sudo bench-turn open "$digest"
```

The smoke script starts disposable PostgreSQL and issues disposable pairing certificates. It calls the application's Processing HTTP route, lets DBOS deliver each command, and checks retained provider session IDs and MCP status events for Claude and Codex.
When testing from the checkout, it requires the pinned Node runtime and installed pnpm workspace dependencies.

For a relay, run `node tooling/deployment/bridge/relay.mjs VM PORT GUEST_DIRECTORY IMAGE` where the coordinator's loopback listener is reachable, with `INTAKE_VM_BUILTIN_TOOLS=1` and one route flag: `INTAKE_VM_CLAUDE_SUBSCRIPTION=1`, `INTAKE_VM_CODEX_SUBSCRIPTION=1` or `INTAKE_VM_API_KEY_PROVIDER=<claude|codex>`. A relay with no route flag refuses to start. One without `INTAKE_VM_BUILTIN_TOOLS=1` starts, but every turn on it fails with `agent_vm_unavailable`.
The operator-side relay requires Lima management access. Each relay carries up to `INTAKE_VM_RELAY_TURNS` turns at once (1–8, default 8), each in a bounded, network-disabled container in the shared VM reusing its guest session storage.
The VM's turn keeper (below) creates and removes every turn container; the relay only asks it to. It starts no guest until a turn needs one: each lane connects to the coordinator and offers itself with a line naming its provider, sign-in method and kind (`bench-lane/2 claude subscription tools`), and the coordinator answers with a start line when a turn or a check of that route needs a connection: `go default` for the route's guest default, `go <version>` for one credential version, or `go probe` for a guest that mounts no credential and only answers checks.
The relay reads the whole start line even when it spans packets. It refuses an invalid line and forwards any bytes following a valid line to the guest connection.
It then starts the guest on that connection, passing the selector to the turn keeper, and offers its next lane, so an idle relay holds no containers.
Each guest is started for one turn or check, which alone may use it. Each start is logged on standard error as `{"event":"guest_launch","run_id":…,"lane_port":…,"selector":…}`.
The relay forwards each guest's standard error by line. A line that starts with `{`, such as a guest's log record or a launch record, is held whole up to 65,536 characters, the intake log's record limit, so another lane's output never lands inside it; other lines are held up to 4,096 characters.
The lane port is the connection's local port, which the coordinator sees as the peer port. Use the run ID to find the containers for that lane.
A plain lane uses `bench-turn-<run>`. A tool lane uses `bench-tool-<run>` for the worker, `bench-tool-<run>-peer` for the supervisor and `bench-tool-<run>-egress` for egress.

A tool turn waits up to 45 seconds for a guest connection and a plain turn waits up to 15 seconds. After a guest greets, the coordinator closes its connection if it remains unclaimed for 30 seconds.
If the connection closes before greeting, the coordinator holds new starts on all routes for 30 seconds to allow cleanup.
The relay does not report when the containers are gone. If no guest greets before the wait expires, check that the runner image is available.

A relay and coordinator from this build must be deployed together: an older coordinator refuses the offer line, and the relay retries it every 500 ms.
This coordinator refuses an older relay's `bench-lane/1` offer or a guest that greets on a started offer without its lane, logging `vm_lane_outdated` once per route.
A turn guest that connects without an offer is refused without that warning. In all three cases the turn waits as for a VM that isn't ready.
The guest directory contains `guest/` for the pairing files and `sessions/` writable by UID 1000. Keep it private inside the VM.
`INTAKE_VM_STATUS_FORWARDING=0` stops a subscription relay carrying its provider's status, credential command and [catalogue connections](credentials.md#model-lists-from-the-guest), so it starts nothing in the provider's containers and the intake API's credential routes cannot reach the guest; the default, `1`, carries them.
A status, command, catalogue or containerized coordinator pump that doesn't report its socket open within 15 seconds is stopped and retried.
The relay logs the first of a run of like failures as `{"event":"relay_peer_start_failed","peer":…,"reason":"exited"|"timeout","detail":…}`, with the end of the command's own error output.
An API-key relay with the fake CLI supports offline controlled execution. The [personal subscription](credentials.md) and [tool worker](#shared-vm-sessions-with-native-tools) instructions configure the selected account and guest egress services.

To exercise the trusted app in its host Docker image as well, pass the app image as a third argument to the smoke script.
It shares only the disposable database's isolated network namespace. For that topology the relay accepts a fifth argument, the coordinator container name, and uses a fixed loopback byte pump inside that container.
Host Docker management remains outside both the coordinator and the guest.

## Turn keeper

`bench-turn-keeper` is the only caller that creates or removes turn containers in the VM. It runs on the VM's host under OpenRC, not in a container, because it restarts Docker after a crash.
Its code is in `keeper/`, and `bridge/turn-keeper.sh VM GUEST_DIRECTORY IMAGE DIGEST MARKER` installs it; `pnpm vm:setup` and `pnpm dev` run that for you.

- **Launches.** The relay runs `bench-turn launch RUN ROUTE KIND DELIVERY GUEST_DIRECTORY IMAGE SELECTOR` in the VM for each turn or check, with the selector its start line named (`default`, `probe` or a version ID).
  The keeper journals the run to disk, creates its containers (the guest container, or the tool worker, its egress and its peer), and the client attaches the relay's connection to the guest with `docker start -ai`.
  The client holds its keeper connection for the whole run: when it ends or dies, the keeper removes every container of the run.
- **Stops.** `bench-turn stop RUN` removes a run from any connection; the relay's overdue path uses it. The keeper retries a failed removal until Docker lists none of the run's containers.
  It then writes the tool worker's digest-checked `.reaped` receipt and a removal record, `runs/RUN.removed`, kept for seven days, before it clears the run from its journal.
- **Credential versions.** When the keeper journals a run, it resolves its selector once: `default` reads the route's guest default from that kind's `store.json`, and a version ID names that version.
  It mounts that one version and nothing else of the route's credentials, and tells the guest's containers what it resolved (`INTAKE_VM_RUN_ID`, `INTAKE_VM_LANE_SELECTOR`, `INTAKE_VM_CREDENTIAL_VERSION`, `none` for no version, and `INTAKE_VM_CREDENTIAL_MISSING`), which the guest greets with.
  A named version that is missing or retired, or a default of none, mounts nothing and is reported missing; the coordinator then settles the turn as waiting for sign-in without sending it.
  A `probe` run mounts no credential; instead its guest gets the keeper's `runs/` directory read-only at `/run/keeper-runs` (the directory is mode 0711 and each record 0644, so a run's record is read only by its known name), and answers a check of an earlier run from that run's removal record and the journal the run's command left.
  The route's own credentials are mounted as follows: Claude's token read-only at `/run/claude-token`, or Codex's sign-in home read-write at `/run/codex-state/account`, with the thread store bound over its thread paths.
  A second socket, `/run/bench-turn-keeper-retire/retire.sock`, answers only `retire` and `release`, and only the credential management containers mount it.
  A delete retires its version first, which the keeper refuses while a journaled run names it; a retired version is never mounted until released, across restarts.
- **Admission.** The keeper refuses every start while closed. `bench-turn close` closes it; `bench-turn drain MS` waits up to that long for runs to end, stops the rest and answers only once the journal is empty; `bench-turn open DIGEST` opens it only for the runner image digest it was installed with.
  An install leaves it closed, so it is closed only while a refresh runs: `pnpm vm:setup` reopens it as its last step, and `pnpm dev`'s refresh reopens it once its relays run.
  Before either reopens it, and before `pnpm dev` starts relays on services it reuses, each credential management container must show its process has finished its start-up credential import and serves: the process writes `/tmp/bench-status/ready` to its private tmpfs, so the file is always the running process's.
  A container not ready within 120 s fails the step with `vm_guest_service_not_ready` and admission stays closed. A start names its own guest directory and image, so relays started by hand and a qualification run's relays launch through the same keeper; `tests/dispatch/smoke.sh` refuses to run while it is closed.
- **Crash recovery.** A keeper that starts with runs in its journal first ends any `docker create` or `docker run` the old keeper left running, then restarts Docker before it answers anything.
  So a create or a remove that was in flight can't finish later. It then removes and records each run. A create call that ends without Docker's answer is treated the same way: the run's removal restarts Docker before it trusts an empty container list.
  A removal that hasn't confirmed its containers gone within 60 s, whatever held it (a hung `rm`, a failing listing, a stalled Docker), gets the same restart, and a result from before a restart is retried, never acted on.
  The Docker restart ends every running turn on the VM. A restart can cut off the reply even after the guest has recorded a result.
  Follow [Lost turn acknowledgement](#lost-turn-acknowledgement) to check what the coordinator can confirm. Every run admitted before the restart makes no further Docker call and gets no successful start answer, and is removed after it, so even a container its launcher starts late is ended.
  The keeper refuses new starts with `docker_recovering` until it is done. Every Docker call is killed with SIGKILL at its deadline, because `docker run -d` passes SIGTERM to its container instead of exiting.
  Each tool run's working directory lives under `/var/lib/bench-turn-keeper/turns`. The guest syncs its reap claim there before the worker acts, so a receipt still due survives a guest reboot.
  A receipt that fails to write, or a directory that fails to go, is retried rather than dropped.
- **Fresh boot.** After starting a stopped VM, the launcher sends full container IDs to `bench-turn sweep`. The launcher and keeper both read the kernel's `btime` from `/proc/stat`.
  The keeper rechecks each turn name, state and creation time and removes only stopped containers created strictly before that timestamp, by ID without forcing removal.
- **First upgrade to install claims.** Before switching checkouts, let all earlier setup processes and their guest installers finish, including any left by a force-quit launcher. Older installers cannot check a new owner's claim.
- **Refresh ownership.** Even a start that reuses the keeper takes the guest install lock. It replaces only the owner its host observed.
  If the owner changes, a delayed shell cannot overwrite it. The installer checks the claim under the install lock. Claim replacement also waits for the keeper's admission lock.
  The keeper checks each managed open, close or drain request against the claim under that lock and holds it until the request finishes, even if the client times out.
  A superseded request fails with `install_superseded`. Manual commands take the same admission lock.
- **Install.** `install.sh` is safe to rerun after an interruption: it starts an installed keeper that isn't running, so it recovers its journal, before closing and draining it.
  A keeper that can't be started or doesn't answer is fenced as on a first install, by restarting Docker and removing every turn container.
  Installs hold a file lock in the VM for their whole run, each with its own staging directory. The code marker is published only once the keeper answers.
  The host takes the keeper as current only when it answers. `pnpm vm:setup` closes and drains a current keeper too, before later steps change policy or services.
  `bench-turn status` shows admission and the journaled runs. The keeper logs to `/var/log/bench-turn-keeper.log` in the VM.
- **First install.** On a VM without the keeper, the installer restarts Docker, removes every `bench-turn-*` and `bench-tool-*` container and checks none remains, then installs the keeper closed.
  `pnpm vm:setup` refuses to run while any relay for the VM runs on the host, so no older launcher can start a turn meanwhile.

For local development, `pnpm vm:setup` does the pairing, provisioning and browser policy steps in one rerunnable command (see [development VM setup](../../docs/development-vm.md)).
For another persistent installation, run the pairing command once with a new coordinator directory outside the checkout and a new directory in the guest.
Use the same directories on each restart. The certificates last one year. Rotation requires a fresh matched pair.

```sh
tooling/deployment/bridge/pair.sh "$vm" "$INTAKE_VM_PAIR" "$guest_directory"
```

Start the coordinator with the VM profile and its pairing directory, then start the relay using the same port and guest directory.
The standard dev launcher reads the two bridge variables for the session worker. For the packaged topology supply the coordinator container name to the relay.
One relay per provider route carries that route's simultaneous turns, within the application's configured slot limit and the [agent VM's capacity](README.md#sizing-the-agent-vm).

A build that changes the guest's or keeper's routes needs both replaced: rebuild and load the runner image, then reinstall the keeper with `turn-keeper.sh`. `pnpm vm:setup` does both. A coordinator closes an offer whose route it no longer has.

For an already provisioned installation, layer `host-runner.compose.yaml` over `host.compose.yaml` with Docker Compose's two `-f` arguments.
Supply the existing API's private runtime settings in `INTAKE_API_RUNTIME_ENV` and the session coordinator's separately provisioned runtime settings in `INTAKE_COORDINATOR_ENV`.
Both need the same actor, target, target context and processing channel secret. The coordinator requires its restricted `INTAKE_AGENT_DATABASE_URL` and its DBOS `INTAKE_AGENT_SCHEDULER_DATABASE_URL`.
Set `INTAKE_AGENT_WRITER_DATABASE_URL` to the dedicated Examine writer role for lot formation. The base fixture provisioner creates the API login.
Supply pre-provisioned coordinator and scheduler roles and authenticated UI ingress for a personal installation. These are prerequisites for the overlay.

Set `INTAKE_COORDINATOR_PAIR` to a directory readable by UID 1000 containing only the coordinator's three pairing files.
Run the relay against the coordinator container on port 14313. PostgreSQL and the bridge stay on namespace-local loopback.
The relay has no network endpoint inside the guest container.

## Shared VM sessions with native tools

Select `INTAKE_PROCESSING_PROFILE=shared-vm-agent/4` on the API and coordinator. Run the current migrations and use matching app and personal runner images. The profile ID is sealed when a job is queued. Claude and Codex each have separate subscription and API-key routes. Route support alone establishes neither account access nor live qualification.

The coordinator also needs `INTAKE_AGENT_PROTECTED_ORIGINS` in `INTAKE_COORDINATOR_ENV`: a comma-separated list of the absolute origins the app is served under and the InvenTree origins it reads or writes, such as `https://bench.example.com,https://inventory.example.com`.
`pnpm dev` sets it automatically. The coordinator turns each origin into a protected host and sends them with every tool turn.
Each turn's provider tunnel refuses those hosts, their subdomains and their public addresses. Without the setting, or with an origin it can't represent, the coordinator refuses to start with `session_agent_configuration_required`.

After provisioning pairing and provider access, install the guest browser policy and the [guest memory](README.md#guest-memory) setup. There is no separate document reader: each tool turn's egress proxy enforces the turn's web policy.

```sh
bash tooling/deployment/bridge/browser-policy.sh "$vm" "$guest_directory"
bash tooling/deployment/bridge/guest-memory.sh "$vm"
INTAKE_VM_BUILTIN_TOOLS=1 INTAKE_VM_CLAUDE_SUBSCRIPTION=1 \
  node tooling/deployment/bridge/relay.mjs "$vm" "$port" "$guest_directory" "$runner_image"
```

For ChatGPT-backed sessions, start a second relay with `INTAKE_VM_CODEX_SUBSCRIPTION=1` in place of the Claude flag. Add the coordinator container name as the final argument for a containerized coordinator.

For [API-key sessions](credentials.md#api-key-relays), keep the subscription relays for management. Start a separate relay per key provider with `INTAKE_VM_BUILTIN_TOOLS=1` and `INTAKE_VM_API_KEY_PROVIDER=claude` or `INTAKE_VM_API_KEY_PROVIDER=codex`.
Omit both subscription flags on each key relay. Never substitute a subscription for a missing key.

A relay can carry simultaneous turns up to its configured limit. Each running tool worker has a 640 MiB memory ceiling and its paired supervisor has a 256 MiB ceiling.
When the kernel kills a Claude CLI for memory, an upgraded guest and coordinator record the failed turn with memory exhaustion (`agent_memory_exhausted`) as its cause, not the provider.
That needs a readable cgroup v2 `memory.events` in the worker whose `oom_kill` count rose, and the guest's final report reaching the coordinator.
Otherwise the turn is recorded as a process failure, or, by an older coordinator or after journal recovery, as a generic failed turn.
The provider tunnel has a 64 MiB ceiling. The coordinator runs no more turns than the VM holds at those ceilings; see [sizing the agent VM](README.md#sizing-the-agent-vm).

Agents use their native shell, file and image tools and provider web search; Claude sessions also have `WebFetch`. `curl` and `WebFetch` reach the web through the turn's egress proxy (`HTTPS_PROXY`).
It always allows the provider's hosts. It allows public HTTPS hosts only when the turn's sealed policy turns public pages on, and only on port 443 to names whose every DNS answer is public and none protected.
A refusal is `403` with the reason in `X-Bench-Refusal`. Public websites receive any data the operator or agent puts in a permitted URL.

Obtain explicit approval for real provider calls and charges. For live qualification on an already linked test deployment, run the following for `provider=claude` and `provider=codex`, each with `web=off` and `web=on`, and each for `stage=research` (a lot session) and `stage=examine` (the batch-level session).
The harness uses host Docker for a disposable PostgreSQL instance and Lima for agent execution. Run the cases one at a time: each starts a relay on `INTAKE_VM_PORT`, which defaults to 14319, so parallel runs need distinct ports.
On exit the harness stops its relay and waits up to 90 s for it to finish its own teardown; a relay still running then fails the case, so the next one can't start beside it.

- **`web=off`:** the attempt seals public pages off. The harness stages a random image in a unique guest directory and checks the app status against its answer. It verifies the saved Python script and that the proxy refused a public page. Claude's `WebFetch` must fail too.
- **`web=on`:** the attempt seals public pages and datasheet guidance. The status must report a provider search result whose URL is on `ti.com`.
  Claude must also read a random recent RFC with `WebFetch` and save its title in the fixture. The harness reads that title itself, keeps it out of the prompt and requires the saved title to match it.
  The harness checks that `curl` downloaded the same RFC 9110 PDF bytes the host fetches, and that the proxy answered the `CONNECT` to a private address with its refusal.

```sh
bash tooling/deployment/tests/dispatch/live-tools.sh \
  "$vm" "$guest_directory" "$runner_image" "$coordinator_pair_directory" "$provider" "$web" "$stage"
```

## Lost turn acknowledgement

If the bridge disconnects after dispatch, a live coordinator has up to 45 seconds to check the original command on the same route.
A probe starts no provider. It checks the same lineage, attempt, turn and command digest. If a probe disconnects, the coordinator can retry within the original deadline.
A disconnect before greeting holds new starts on every route for 30 seconds. That cleanup time counts against the deadline.

- A matching terminal result received in time settles the turn as recorded, without replay.
- If the journal is absent or incomplete, a matching keeper removal record for the run can confirm interruption for a plain or tool turn.
- Without a conclusive reply, the slot stays held for a removal check. Even a recorded result can remain unconfirmed if the cleanup hold outlasts the deadline. Preserve the guest journal and inspect the retained attempt.

Cancellation requires proof of removal. After an intake worker restart, the worker uses each held slot's recorded command to check removal through a relay.
It releases the slot on confirmation and marks the session interrupted. An unconfirmed slot blocks startup with `agent_reap_confirmation_required` and logs the attempt and reason.

Stop the coordinator before its relays, so a stopping coordinator can still confirm its turns' removal through a relay's next connection. It waits up to 30 s for that, then for its scheduler, which the packaged service's 60 s `stop_grace_period` covers.

## Evidence delivery mode

Set `INTAKE_VM_EVIDENCE_DELIVERY=file` in the development environment to return temporary file paths instead of inline images from `fetch_evidence` inside tool-capable VM sessions.
Restart `pnpm dev` to apply it; the managed launcher refreshes an outdated runner image. For manually managed installations, rebuild/load the runner image and set the variable on each tool-capable provider relay before restarting those relays.
An existing turn keeps its selected mode.

File delivery is the default, including for an empty value. Explicit `inline` keeps the inline image and local file. Other values are refused.
Both Claude and Codex receive the setting. Tool-less and direct native sessions retain their existing delivery. The setting controls representation.
It does not change evidence permission. File delivery does not apply the 8 MiB run image budget; inline delivery does.

The development launcher forwards the selected mode to the session coordinator as well as the relay, because the coordinator decides the budget before the guest writes the file.
A deployed coordinator needs the same `INTAKE_VM_EVIDENCE_DELIVERY` value as its relays. Unset on a coordinator that has a VM bridge means file, matching the relay default.
Set `inline` on the coordinator too, or it will treat the images as files and stop applying the budget while the relay still inlines them.

File mode verifies and saves the same image bytes and returns citation metadata and a local path, with instructions to open it through the provider's image/file tool, and not to load it into a script or image library.
The path lasts only for that turn; a later turn must fetch again. Photo-view history still means prepared for delivery, not confirmed visual inspection.
File mode avoids base64 image data in the response the model sees. One tool reply still has to fit the evidence frame, and a provider image-view notification can still be too large for that provider.

`INTAKE_VM_EVIDENCE_IMAGE` sets the coordinator's limit on an evidence reply. The default, `preview`, keeps the 12 MiB evidence frame.
`original` removes that limit; only the 20 MiB upload limit then bounds a reply, and the paired supervisor holds a reply several times over while forwarding it, within its 256 MiB ceiling (#444).
Set it in the development environment or the deployed coordinator environment, and restart the coordinator to apply. Either way `fetch_evidence` sends the bounded preview of a photo, a region or a PDF page, so no reply it sends reaches the 12 MiB frame.
