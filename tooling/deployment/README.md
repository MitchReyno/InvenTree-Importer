# Shared VM packaging fixture

From the repository root, build the images in the Mac Docker context.

```sh
export INTAKE_APP_IMAGE=bench-intake-app:shared-vm-fixture
export INTAKE_GUEST_IMAGE=bench-intake-personal-guest:shared-vm-fixture
docker buildx build --load --platform linux/arm64 -f tooling/deployment/images/app.Dockerfile -t "$INTAKE_APP_IMAGE" .
docker buildx build --load --platform linux/arm64 -t "$INTAKE_GUEST_IMAGE" tooling/deployment/guest
```

The personal image contains the operator-installed provider CLIs. Keep it private. Their npm tarball integrity hashes are in the guest lockfile. Codex's LICENSE and NOTICE come from the upstream rust-v0.166.0 tag. The Chromium seccomp profile comes from Playwright v1.56.1, with chroot allowed for the browser's inner user namespace. The container runs as UID 1000 with all container capabilities dropped, no-new-privileges and a read-only root. For the offline fixture, Compose disables networking. OS packages are resolved at build time. Transfer the built image to reuse the exact bytes.

Create two independent 32-byte hex passwords with private file permissions. Use distinct new volumes for a new fixture. PostgreSQL and the API share a network namespace with loopback access only. The database owner is available to the one-shot provisioner. The API gets its own database login and blob volume.

```sh
umask 077
state=$(mktemp -d)
export INTAKE_ADMIN_PASSWORD_FILE="$state/admin" INTAKE_API_PASSWORD_FILE="$state/api"
openssl rand -hex 32 > "$INTAKE_ADMIN_PASSWORD_FILE"
openssl rand -hex 32 > "$INTAKE_API_PASSWORD_FILE"
docker compose -p bench-host-fixture -f tooling/deployment/host.compose.yaml up -d
docker compose -p bench-host-fixture -f tooling/deployment/host.compose.yaml logs api
```

Retain the same password files for subsequent starts of that project. Wait for web_ready, then use the container's loopback to exercise the static app and bootstrap endpoint. The host manifest currently covers database initialization, schema migrations and API startup. The guest manifest currently provides an offline tool container for qualification. For app dispatch and account linking, configure the coordinator and provider relays below. Operator-managed authenticated same-origin ingress is required for access outside loopback.

On an Apple Silicon Mac with Lima 2.3 and Docker installed, create a dedicated VM. Run these commands from the repository root in the same shell as the build commands. The pinned Alpine image runs a second Docker engine in the VM. Only the Compose file, browser policy, smoke script and built image cross the boundary.

```sh
vm=bench-agent-m1
limactl start --tty=false --vm-type=vz --name="$vm" tooling/deployment/lima/agent.yaml
docker save "$INTAKE_GUEST_IMAGE" | limactl shell --workdir=/ "$vm" sudo docker load
tar -C tooling/deployment -cf - guest.compose.yaml guest/browser-seccomp.json tests/guest-tools-smoke.sh |
  limactl shell --workdir=/ "$vm" sh -ec 'mkdir -p ~/qualification; tar -xf - -C ~/qualification'
limactl shell --workdir=/ "$vm" sh -ec '
  cd ~/qualification
  sudo env INTAKE_GUEST_IMAGE="$1" docker compose -p bench-guest -f guest.compose.yaml up -d
  sudo docker exec -i bench-guest-tools-1 sh -s < tests/guest-tools-smoke.sh
' sh "$INTAKE_GUEST_IMAGE"
```

If first-boot SSH drops during provisioning, inspect the instance with `limactl list` and the Lima host-agent log. On the qualification M1 a restart of that VM restored SSH. Verify Docker and Compose are present inside the VM before loading the image. To pause the fixture while preserving the guest disk, run `limactl stop "$vm"`.

### Raspberry Pi 5

Use 64-bit Raspberry Pi OS with a writable KVM device, QEMU, AArch64 UEFI firmware and Lima 2.3. Place the VM, image archives and Docker data on SSD. Check the actual device backing each path before launch. The qualification Pi boots from NVMe, so its home directory and Docker data root already reside there.

```sh
test -r /dev/kvm && test -w /dev/kvm
findmnt -T "$HOME"
findmnt -T "$(docker info --format '{{.DockerRootDir}}')"
qemu-system-aarch64 --version
limactl --version
free -h
vm=bench-pi
limactl start --tty=false --vm-type=qemu --cpus=3 --memory=4 --name="$vm" tooling/deployment/lima/agent.yaml
```

The Pi's VM gets 3 CPUs and 4 GiB rather than the template's 4 and 4, so InvenTree, PostgreSQL, the intake server and the media decoder keep a core and about 4 GB of the Pi's 8 GB; see [sizing the agent VM](#sizing-the-agent-vm).

For a per-user QEMU installation, include the Debian ipxe-qemu ROMs in QEMU's data directory. Pass that directory via QEMU's `-L` option and point Lima's `firmware.images` entry at the extracted AArch64 UEFI code file. Use the same Compose and smoke commands as on the Mac, substituting the Pi VM name. Transfer private images with `docker save` and `docker load`. Load the app into host Docker and the personal tools into guest Docker. Starting the host fixture requires separate synthetic secrets, a fresh Compose project name and its own volumes.

On an installation that shares RAM with live services, stop the fixture after qualification. From the host manifest directory with the same Compose project and password file variables, use `docker compose -p "$project" -f host.compose.yaml stop` and `limactl stop "$vm"`. Both commands retain fixture data.

### App-to-guest dispatch

Set `INTAKE_PROCESSING_PROFILE=shared-vm-agent/1` on the API and session coordinator. Set `INTAKE_VM_PAIR` and `INTAKE_VM_PORT` on the coordinator. The pairing directory contains a dedicated installation CA certificate in `ca.pem`, the coordinator certificate in `cert.pem` with DNS SAN `bench-coordinator`, and its private key in `key.pem`. The guest identity uses the same filenames with SAN `bench-guest`. Keep the CA signing key offline and the private keys readable only by their owners. The bridge listens on IPv4 loopback inside the coordinator's network namespace.

Build the runner from the compatible ARM64 app and personal tools images. The default target includes the provider CLIs. The controlled-provider target substitutes the two CLI protocols with deterministic executables for offline qualification.

```sh
docker build --build-arg APP_IMAGE="$INTAKE_APP_IMAGE" \
  --build-arg PERSONAL_TOOLS_IMAGE="$INTAKE_GUEST_IMAGE" \
  -f tooling/deployment/images/runner.Dockerfile --target controlled-provider \
  -t bench-intake-runner:controlled .
docker save bench-intake-runner:controlled | limactl shell --workdir=/ "$vm" sudo docker load
tooling/deployment/tests/dispatch/smoke.sh "$vm" bench-intake-runner:controlled
```

The smoke script starts disposable PostgreSQL and issues disposable pairing certificates. It calls the application's Processing HTTP route, lets DBOS deliver each command, and checks retained provider session IDs and MCP status events for Claude and Codex. A separate scripted session submits a proposal, asks a question and resumes after the answer. When testing from the checkout, it requires the pinned Node runtime and installed pnpm workspace dependencies.

For the relay, run `node tooling/deployment/bridge/relay.mjs VM PORT GUEST_DIRECTORY IMAGE` where the coordinator's loopback listener is reachable. The operator-side relay requires Lima management access. Each relay carries up to `INTAKE_VM_RELAY_TURNS` turns at once (1–8, default 8), each in a bounded, network-disabled container in the shared VM reusing its guest session storage. The VM's turn keeper (below) creates and removes every turn container; the relay only asks it to. It starts no guest until a turn needs one: each lane connects to the coordinator and offers itself with a line naming its route (`bench-lane/1 claude tools`), and the coordinator answers `go` when a turn or a removal check of that route needs a connection. The relay then starts the guest on that connection and offers its next lane, so an idle relay holds no containers. Each start is logged on standard error as `{"event":"guest_launch","run_id":…,"lane_port":…}`: the run ID names its `bench-tool-<run>` containers and the lane port is the connection's local port, the peer port the coordinator sees. A guest the coordinator asked for that no turn takes within 30 s is closed, and one that closes before it greets holds back every route's next start for 30 s while its containers are removed (a time bound: the relay doesn't report when they are gone). A relay none of whose guests greets within a turn's wait (a missing runner image, say) reads as unavailable, not busy. A relay and coordinator from this build must be deployed together: an older coordinator refuses the offer line, and the relay retries it every 500 ms. An older relay, which starts its guest at once, still works with this coordinator. The guest directory contains `guest/` for the pairing files and `sessions/` writable by UID 1000. Keep it private inside the VM. `INTAKE_VM_STATUS_FORWARDING=0` stops a subscription relay carrying its provider's status, credential command and catalogue connections (below), so it starts nothing in the provider's containers and the intake API's credential routes cannot reach the guest; the default, `1`, carries them. The ordinary relay supports offline controlled execution. The personal subscription and tool-worker sections below configure the selected account and guest egress services.

To exercise the trusted app in its host Docker image as well, pass the app image as a third argument to the smoke script. It shares only the disposable database's isolated network namespace. For that topology the relay accepts a fifth argument, the coordinator container name, and uses a fixed loopback byte pump inside that container. Host Docker management remains outside both the coordinator and the guest.


### Turn keeper

`bench-turn-keeper` is the only caller that creates or removes turn containers in the VM. It runs on the VM's host under OpenRC, not in a container, because it restarts Docker after a crash. Its code is in `keeper/`, and `bridge/turn-keeper.sh VM GUEST_DIRECTORY IMAGE DIGEST MARKER` installs it; `pnpm vm:setup` and `pnpm dev` run that for you.

- **Launches.** The relay runs `bench-turn launch RUN ROUTE KIND DELIVERY GUEST_DIRECTORY IMAGE` in the VM for each turn. The keeper journals the run to disk, creates its containers (the guest container, or the tool worker, its egress and its peer), and the client attaches the relay's connection to the guest with `docker start -ai`. The client holds its keeper connection for the whole run: when it ends or dies, the keeper removes every container of the run.
- **Stops.** `bench-turn stop RUN` removes a run from any connection; the relay's overdue path uses it. The keeper retries a failed removal until Docker lists none of the run's containers. It then writes the tool worker's digest-checked `.reaped` receipt and a removal record, `runs/RUN.removed`, kept for seven days, before it clears the run from its journal.
- **Admission.** The keeper refuses every start while closed. `bench-turn close` closes it; `bench-turn drain MS` waits up to that long for runs to end, stops the rest and answers only once the journal is empty; `bench-turn open DIGEST` opens it only for the runner image digest it was installed with. Installing or refreshing leaves it closed, and `pnpm dev`'s managed launcher opens it once its relays run. A start names its own guest directory and image, so a qualification run's relays launch through the same keeper; `tests/dispatch/smoke.sh` opens a closed keeper for its run and closes it again at cleanup.
- **Crash recovery.** A keeper that starts with runs in its journal restarts Docker before it answers anything, so a create or a remove that was in flight can't finish later, then removes and records each run. `bench-turn status` shows admission and the journaled runs. The keeper logs to `/var/log/bench-turn-keeper.log` in the VM.
- **First install.** On a VM without the keeper, the installer restarts Docker, removes every `bench-turn-*` and `bench-tool-*` container and checks none remains, then installs the keeper closed. `pnpm vm:setup` refuses to run while any relay for the VM runs on the host, so no older launcher can start a turn meanwhile.

For local development, `pnpm vm:setup` does the pairing, provisioning and browser policy steps below in one rerunnable command (README, "VM agent runner"). For another persistent installation, run the pairing command once with a new coordinator directory outside the checkout and a new directory in the guest. Use the same directories on each restart. The certificates last one year. Rotation requires a fresh matched pair.

```sh
tooling/deployment/bridge/pair.sh "$vm" "$INTAKE_VM_PAIR" "$guest_directory"
```

Start the coordinator with the VM profile and its pairing directory, then start the relay using the same port and guest directory. The standard dev launcher reads the two bridge variables for the session worker. For the packaged topology supply the coordinator container name to the relay. One relay per provider route carries that route's simultaneous turns, within the application's configured slot limit and the [agent VM's capacity](#sizing-the-agent-vm).

For an already provisioned installation, layer `host-runner.compose.yaml` over `host.compose.yaml` with Docker Compose's two `-f` arguments. Supply the existing API's private runtime settings in `INTAKE_API_RUNTIME_ENV` and the session coordinator's separately provisioned runtime settings in `INTAKE_COORDINATOR_ENV`. Both need the same actor, target, target context and processing channel secret. The coordinator requires its restricted `INTAKE_AGENT_DATABASE_URL` and its DBOS `INTAKE_AGENT_SCHEDULER_DATABASE_URL`. Set `INTAKE_AGENT_WRITER_DATABASE_URL` to the dedicated Examine writer role for lot formation. The base fixture provisioner creates the API login. Supply pre-provisioned coordinator and scheduler roles and authenticated UI ingress for a personal installation. These are prerequisites for the overlay.

Set `INTAKE_COORDINATOR_PAIR` to a directory readable by UID 1000 containing only the coordinator's three pairing files. Run the relay against the coordinator container on port 14313. PostgreSQL and the bridge stay on namespace-local loopback. The relay has no network endpoint inside the guest container.

### Personal Claude subscription

Use the final `personal` runner image for this deployment. Run the unmodified `claude setup-token` locally and keep its result private. Settings › Agents accepts it for your own Claude Code subscription. [Claude Code authentication](https://code.claude.com/docs/en/authentication#generate-a-long-lived-token)

After pairing, provision the guest services. The scripts publish no port: the credential process serves only Unix sockets that the subscription relay carries to the paired coordinator.

```sh
tooling/deployment/bridge/personal-claude.sh "$vm" "$guest_directory" "$personal_image"
```

For `pnpm dev`, set `INTAKE_RUN_AGENTS_IN_VM=true` with the coordinator pair and port. Real subscription sessions also need `INTAKE_USE_MOCK_AI_AGENTS=false` (see [choosing what the app runs](../../docs/development.md#choosing-what-the-app-runs)). The Settings › Agents dialogs send credential commands to the intake API, which passes them to the guest through the subscription relay, so no tunnel, proxy route or management key is needed. Keep the guest credential directory outside backups and image builds. An `operator` directory or host key file left by an earlier setup is no longer read; `operator-key.sh` stays only for an older guest image.

Rerunning a provider script replaces only that provider's containers, for example to move to a new runner image. It refuses with `vm_guest_service_conflict` when a container of the same name mounts another installation's directories, and removes nothing. The credential store and egress directories stay, so sign-ins are kept.

With the subscription relay below running, choose **Subscription token…** on the Claude card in **Settings › Agents**, enter the setup token, and explicitly save it. The dialog checks the token's shape first and closes once the VM confirms it is stored. The card shows configuration status only. Replace and remove use the last acknowledged revision. Removing the credential blocks future launches. An already running provider process retains its environment until exit.

Start a dedicated subscription relay beside the ordinary relay. The optional final argument is the coordinator container name when the coordinator runs in host Docker.

```sh
INTAKE_VM_CLAUDE_SUBSCRIPTION=1 node tooling/deployment/bridge/relay.mjs \
  "$vm" "$INTAKE_VM_PORT" "$guest_directory" "$personal_image"
```

Choose **Claude**, **Subscription**, and a model in the existing defaults form, then start a new Processing session. The guest egress service must be running during inference. It accepts CONNECT to `api.anthropic.com:443` over a guest Unix socket and pins each outgoing connection to a resolved public IPv4 address. Other session containers receive neither this socket nor the credential volume.

### Sign in with ChatGPT

Run `personal-codex.sh` in an installation paired with `pair.sh`. Like the Claude script, it publishes no port.

```sh
tooling/deployment/bridge/personal-codex.sh "$vm" "$guest_directory" "$personal_image"
```

With the Codex subscription relay below running, choose **Sign in to ChatGPT…** on the Codex card, then **Sign in with ChatGPT**. Enter the displayed code at OpenAI's verification page and approve it. Before starting, enable device code sign-in for Codex in [ChatGPT Security Settings](https://chatgpt.com/#settings/Security) or ask the workspace administrator to enable it. If you enabled the setting after requesting a code, cancel that login and request a new code. The dialog waits for the guest to confirm a ChatGPT account and then closes. Closing it earlier makes one final check, which completes an approved login, and cancels a login still pending. **Disconnect ChatGPT** logs out the guest account. The guest refuses credential changes while a Codex subscription turn holds the account lock. [Codex app-server authentication](https://developers.openai.com/codex/app-server#authentication)

Start a dedicated Codex subscription relay alongside any other relays. The guest’s persistent `codex-state` directory holds Codex credentials and session data. Keep it private and exclude it from backups. The subscription container receives a provider-specific HTTPS proxy that accepts `auth.openai.com` and `chatgpt.com` on port 443.

```sh
INTAKE_VM_CODEX_SUBSCRIPTION=1 node tooling/deployment/bridge/relay.mjs \
  "$vm" "$INTAKE_VM_PORT" "$guest_directory" "$personal_image"
```

Choose **Codex** and **Subscription** in the default settings form before starting a new Processing session. The opt-in process test uses `INTAKE_TEST_LIVE_CODEX=chatgpt-subscription` and requires the paired guest and a disposable PostgreSQL instance.

### Provider status

The intake server reads each provider's sign-in status at `GET /api/v1/agents/provider-status`: whether a Claude setup token is saved (with its save time, when this image recorded one), and whether Codex is signed in, signing in or signed out, each with the time it was checked. Codex's sign-in is checked in the background, because one check takes longer than the read may wait: a read reports the last check, when it ran and whether a newer one is running, and "checking" until the first one finishes. A read starts a new check when there is no result or the last check ended over a minute ago; **Check again** starts one unless a check is already running or the last one started under 5 seconds ago. No check starts within 5 seconds of the previous one's start, except the first after a sign-in change. Update the intake server (API and session worker) and the frontend together, from one build, and then refresh the runner image: an older image still reports Codex, but Check again then reads as unknown (`service_unavailable`) until it is refreshed. Settings › Agents shows it on the provider cards, read when the page opens, after a sign-in change and on **Check again**. A provider whose status can't be read is unknown with the reason, never signed out: no agent sessions in this deployment, the session worker didn't answer, the VM isn't connected, the credential service is missing or older than the status read, it is busy with a sign-in change, it didn't answer in time, or Codex's first check hasn't finished. When a provider's latest session used the subscription and the provider refused its sign-in, the answer also names that session.

The read never changes sign-in state: it opens the Claude store read-only, and reads the Codex account without a refresh or any sign-in action (the Codex app-server may still write its own caches and logs, as it does for every turn). Each credential process serves it on a private socket inside its own container, published nowhere. The subscription relay for each provider carries one status connection from that socket to the coordinator, with `docker exec`, and the credential process authenticates it with the guest pairing identity, so only the paired coordinator can ask. The provider scripts therefore mount the guest pairing directory read-only into the two management containers. The API asks the session worker through the database and waits at most 2 seconds.

A runner image that changes the guest needs the image refreshed, and the provider scripts run again so the management containers restart on it with the pairing mount. Managed `pnpm dev` rebuilds the image and reprovisions the containers; with `INTAKE_VM_MANAGED=false` it only warns that the image is stale, so run `pnpm vm:setup`. For another installation, load the new image and rerun `personal-claude.sh` and `personal-codex.sh`, then restart the subscription relays. Until then, an image older than the status read reads as unknown (`guest_outdated` or `service_unavailable`), and one without the paired command endpoint refuses credential changes (`credential_guest_outdated`). An image that has both keeps answering, but its management containers from before the browser-facing listener was removed keep serving that listener inside the guest until they are replaced. Their mounts changed, so managed `pnpm dev` and `pnpm vm:setup` replace them; another installation reruns both provider scripts.

An attempt sealed with an effort (the agent settings save one per step and per provider) needs a runner image from a build with migration `0042`: an older guest refuses its manifest, and the turn fails before the CLI starts. Apply the migration and refresh the API and coordinator roles' grants before starting the new build's API and session worker. Attempts on Default carry no effort and run on either image.

Likewise, an attempt sealed with a step's instructions (saved in Settings › Agents for Examine, Research or Images) needs a runner image from a build with migration `0045`: an older guest refuses its manifest, and the turn fails before the CLI starts. Apply the migration and refresh the API role's grants before starting the new build's API and session worker, and refresh the runner image. Attempts of a step without instructions run on either image.

Migration `0068` adds `agent_session_raw_output`, which stays empty until a later build turns raw output retention on. Apply it, then refresh the coordinator role's grants the way they were provisioned, before starting the new build's session worker. The grants also set that role's two parameter-logging limits to `0`, which needs a superuser; a provisioner without that right still grants the rest and logs `raw_output_parameter_logging_unset`. Once a build turns retention on, its session worker opens one connection more than before, for raw output's store and sweep; this build opens none. Before then, raise the coordinator role's connection limit to at least five (`ALTER ROLE … CONNECTION LIMIT 5`); leave a higher or unlimited one as it is. A worker whose role allows fewer logs `raw_output_connection_unavailable` at start and runs no raw output work. Its archives keep the table without its rows.

Migration `0049` adds `agent_session.startup_timeouts`, which the coordinator's runner role updates in every turn's settlement. Apply it, then refresh the coordinator role's grants the way they were provisioned, before starting the new build's session worker: without the grant, every settlement is refused and its slot stays held. Deploy the relays, the coordinator and the runner image from the same build, since the relays' lane offers need this coordinator.

### Model lists from the guest

The session worker reads each signed-in provider's model list in the guest, without a turn, and serves it at `GET /api/v1/agents/models`. The read is served on a private catalogue socket, and the subscription relay carries two connections for it beside the status one, so a read of several seconds holds neither a status read nor the worker's sign-in check.

- **Claude:** a third container, `bench-claude-catalog`, starts the pinned Claude CLI and sends only its `initialize` request, with the saved token. Like a turn container it has no network, only the Anthropic-only egress socket; it mounts the token store and the egress directory read-only, with the pairing identity, and has a 64 MiB `/tmp`, 512 MiB and 128 processes for the CLI. Offline, the pinned 2.1.319 answers only its built-in aliases, which the worker refuses, so the list needs that egress. It answers the same for a setup token, which can't tell it the account, so a Claude subscription signed in with one keeps the built-in list, and Settings says so; that read is tried again every 12 hours, or on **Check again**. Apply migration `0047` before starting the API and session worker from a build that records it, and reload open app tabs afterwards, since an older page refuses a catalogue answer with the new state; the guest image is unchanged.
- **Codex:** the management container runs app-server `model/list` under the shared account lock turns take, through its Codex egress, as its account checks do.

Neither read sends a user message or starts a paid turn. The guest's API-key routes have no key, so those modes keep the built-in list.

### Credential commands from the guest

Each subscription relay also carries one connection for its credential process's command socket (`/tmp/bench-status/command.sock`), beside the status and catalogue ones. The intake API's credential routes reach the guest through it. A guest image older than the coordinator greets without the command capability, and the API reports `credential_guest_outdated` until it is replaced. Deploy the relays, the coordinator and the runner image from the same build.

Refresh the runner image and rerun both provider scripts after updating the intake server; managed `pnpm dev` does both. Until then a provider's read fails as `guest_outdated` (an older image) or `unavailable` (containers not yet restarted on the new one), and Settings shows the last stored or built-in list.

### Shared VM sessions with native tools

Select `INTAKE_PROCESSING_PROFILE=shared-vm-agent/3` on both the API and coordinator. Run the current migrations and use matching app and personal runner images. The profile ID is sealed when a job is queued. A `shared-vm-agent/3` coordinator fails any retained `shared-vm-agent/2` attempt with `agent_profile_retired`, keeping its history; run that step again. The tool worker currently supports the two personal subscription routes.

The coordinator also needs `INTAKE_AGENT_PROTECTED_ORIGINS` in `INTAKE_COORDINATOR_ENV`: a comma-separated list of the absolute origins the app is served under and the InvenTree origins it reads or writes, such as `https://bench.example.com,https://inventory.example.com`. `pnpm dev` sets it automatically. The coordinator turns each origin into a protected host and sends them with every tool turn. Each turn's provider tunnel refuses those hosts, their subdomains and their public addresses. Without the setting, or with an origin it can't represent, the coordinator refuses to start with `session_agent_configuration_required`.

After provisioning pairing and provider access, install the guest browser policy and the [guest memory](#guest-memory) setup. There is no separate document reader: each tool turn's egress proxy enforces the turn's web policy.

```sh
bash tooling/deployment/bridge/browser-policy.sh "$vm" "$guest_directory"
bash tooling/deployment/bridge/guest-memory.sh "$vm"
INTAKE_VM_BUILTIN_TOOLS=1 INTAKE_VM_CLAUDE_SUBSCRIPTION=1 \
  node tooling/deployment/bridge/relay.mjs "$vm" "$port" "$guest_directory" "$runner_image"
```

For ChatGPT-backed sessions, start a second relay with `INTAKE_VM_CODEX_SUBSCRIPTION=1` in place of the Claude flag. Add the coordinator container name as the final argument for a containerized coordinator. Each relay carries several turns at once, as above. Each running tool worker has a 640 MiB memory ceiling and its paired supervisor has a 256 MiB ceiling. When the kernel kills a Claude CLI for memory, an upgraded guest and coordinator record the failed turn with memory exhaustion (`agent_memory_exhausted`) as its cause, not the provider. That needs a readable cgroup v2 `memory.events` in the worker whose `oom_kill` count rose, and the guest's final report reaching the coordinator. Otherwise the turn is recorded as a process failure, or, by an older coordinator or after journal recovery, as a generic failed turn. The provider tunnel has a 64 MiB ceiling. The coordinator runs no more turns than the VM holds at those ceilings; see [sizing the agent VM](#sizing-the-agent-vm).

Agents use their native shell, file and image tools and provider web search; Claude sessions also have `WebFetch`. `curl` and `WebFetch` reach the web through the turn's egress proxy (`HTTPS_PROXY`). It always allows the provider's hosts. It allows public HTTPS hosts only when the turn's sealed policy turns public pages on, and only on port 443 to names whose every DNS answer is public and none protected. A refusal is `403` with the reason in `X-Bench-Refusal`. Public websites receive any data the operator or agent puts in a permitted URL.

For live qualification on an already linked test deployment, run the following for `provider=claude` and `provider=codex`, each with `web=off` and `web=on`, and each for `stage=research` (a lot session) and `stage=examine` (the batch-level session). The harness uses host Docker for a disposable PostgreSQL instance and Lima for agent execution. Run the cases one at a time: each starts a relay on `INTAKE_VM_PORT`, which defaults to 14319, so parallel runs need distinct ports.

- **`web=off`:** the attempt seals public pages off. The harness stages a random image in a unique guest directory and checks the app status against its answer. It verifies the saved Python script and that the proxy refused a public page. Claude's `WebFetch` must fail too.
- **`web=on`:** the attempt seals public pages and datasheet guidance. The status must report a provider search result whose URL is on `ti.com`. Claude must also read a random recent RFC with `WebFetch` and save its title in the fixture. The harness reads that title itself, keeps it out of the prompt and requires the saved title to match it. The harness checks that `curl` downloaded the same RFC 9110 PDF bytes the host fetches, and that the proxy answered the `CONNECT` to a private address with its refusal.

```sh
bash tooling/deployment/tests/dispatch/live-tools.sh \
  "$vm" "$guest_directory" "$runner_image" "$coordinator_pair_directory" "$provider" "$web" "$stage"
```

### Verify a release or roll back the image pair

Build the personal target with the same app and tools image references used for qualification. Give the app and the resulting runner version-specific tags. Load the app into host Docker and the runner into the dedicated Lima guest. On the source installation, record the full image configuration digests and platforms from both engines.

```sh
tooling/deployment/image-manifest.sh "$vm" "$app_image" "$runner_image" > release.images
```

Transfer the two images and the manifest through your trusted deployment channel. On the destination, run the same command with the local VM name into a temporary file and compare the result before starting the services.

```sh
observed=$(mktemp)
tooling/deployment/image-manifest.sh "$vm" "$app_image" "$runner_image" > "$observed" &&
  diff -u release.images "$observed"
```

The verifier uses Python 3 and exports the selected platform when the engine reports a manifest digest as its image ID. These are Docker image configuration digests suitable for verifying a save/load transfer. Pulling from a registry requires the registry manifest digest. Guest OS packages are resolved during the build, so rebuilding the Dockerfiles can produce different images.

Keep the previous image pair and its manifest until the replacement has completed a turn. For an image rollback, drain active sessions, stop the coordinator and then the relays, verify the previous pair, and restart with those two references and the same pairing, session and credential directories. The API and both agent workers refuse, when they start, a database whose migrations differ from their own, so an older one can't start on a database a newer build migrated; rolling back across a migration, such as `0040`, needs the database backup taken before it. The check runs only at start: it does not stop a process that is already running.

To roll out a build with a migration, drain and stop every process of the old build (API, coordinator and any other worker) before applying it. Stop the coordinator while its relays are still running, so its turns can settle, and stop the relays once it has exited. Then apply the migration and start the matching build.

Stop the agent workers of the old build before starting new ones even when no migration ships, and never run two builds' workers for one actor. A starting worker waits for a lost worker's claims and settlements still in flight only when those writes check the supervisor lock, which builds before this one don't (`intake-server/src/agents/supervisor-fence.ts`).

### Lost turn acknowledgement

If the bridge disconnects after dispatch, a compatible coordinator has a 15-second window to ask another paired peer on the same route for the recorded outcome. The peer reads the journal entry for the same lineage, attempt, turn and command digest. A complete match lets the coordinator settle the original session without invoking the provider again.

A missing, partial or conflicting journal leaves the session awaiting reconciliation. Preserve the guest session journal and investigate the retained attempt before retrying. For a compatible tool worker, cancellation closes the original relay and starts a separate removal check. The VM launcher removes that worker container and records the exact command digest. A paired supervisor verifies that receipt before the coordinator releases the slot. A missing receipt keeps the slot held.

The same check covers a coordinator restart. Each held slot records the exact command its turn sent, and a starting coordinator asks the guest for that command's removal receipt through a relay. It releases the slot once the receipt is confirmed and then marks the session interrupted. A slot it cannot confirm keeps the coordinator from starting with `agent_reap_confirmation_required`, logging the attempt and reason.

Stop the coordinator before its relays, so a stopping coordinator can still confirm its turns' removal through a relay's next connection. It waits up to 30 s for that, then for its scheduler, which the packaged service's 60 s `stop_grace_period` covers.

### Packaged media decoding

Build the decoder from the repository's media Dockerfile and the dispatcher from the same app image as the media worker. The dispatcher uses a pinned Docker CLI. Build these as private Linux ARM64 images, load them into the trusted host engine, and obtain the decoder image ID on that engine.

```sh
docker buildx build --load --platform linux/arm64 -f intake-server/media-image/Dockerfile -t "$decoder_tag" .
docker buildx build --load --platform linux/arm64 --build-arg APP_IMAGE="$INTAKE_APP_IMAGE" \
  -f tooling/deployment/images/dispatcher.Dockerfile -t "$INTAKE_DISPATCHER_IMAGE" .
export INTAKE_MEDIA_DECODER_IMAGE=$(docker image inspect --format '{{.Id}}' "$decoder_tag")
```

Layer `host-media.compose.yaml` over `host.compose.yaml`. Set `INTAKE_ENGINE_SOCKET` to the trusted engine socket path and `INTAKE_ENGINE_SOCKET_GID` to its numeric group **as seen inside Linux containers**. Set `INTAKE_MEDIA_RUNTIME_ENV` to the private file containing the media worker's restricted database URL and provisioned actor, target and target-context IDs. Use the same retained blob volume as the API.

Start `decoder-dispatch` before the media clients. The dispatcher owns the engine socket, the immutable decoder image and the host slot limit. Keep one dispatcher installation per engine. Use either this deployment or a direct development launcher for the engine. Each decoder retains its one-CPU, 1 GiB memory and 32-PID limits. The default dispatcher has one slot; two slots permit up to two CPUs and 2 GiB for decoder containers in addition to worker, dispatcher and database memory. Use two slots for the qualified MacBookPro18,3 profile with 32 GiB host memory and a six-vCPU, 8.7 GiB Docker Desktop engine. Raspberry Pi 5 and unqualified hosts use one slot. Direct development and one-shot workers share the local owner in the private directory `/tmp/bench-intake-media-launcher`. It also defaults to one slot. On a qualified development host, stop the drain and workers, write `2` to the owner-only regular file `slots` in that directory, then restart them. Restore `1` to revert.

Run `docker compose run --rm media` with the selected manifests for a single eligible photo. For continuous processing, set `INTAKE_MEDIA_DRAIN=1` on the existing figure service and start `figure-render`. Its primary worker handles photos, backfill and figures, including retention sweeps. A qualified host can set `INTAKE_MEDIA_DECODER_SLOTS=2` for the dispatcher and drain service. The secondary worker handles photos only. With drain disabled the figure service keeps its notification-driven behavior.

Upgrade the dispatcher first at one slot. Old clients can still submit individual decode packets. New clients reserve and activate a slot before claiming a row and release it after publication. Stop admitting new work and drain workers before changing capacity or downgrading. Replace clients with their previous version before reverting the dispatcher. A lost client connection releases unused capacity. If it has already launched a child, the dispatcher holds capacity until the engine confirms that child exited. An ambiguous durable claim requires its existing reconciliation procedure.

When all configured slots are occupied, the worker reports that the decoder is busy and leaves the command queued for the next run. If an admitted decode receives an explicit busy refusal before execution, the worker records a deferral. A later worker can take that command. To upgrade to a build with migration `0041`, stop `figure-render` and run no media worker from the old build, since the media services don't check the schema: an old sweep would delete question pictures the new one keeps for a restored photo, and an old worker never takes a deferred command. Apply the migration, refresh the media role's grants the way they were provisioned (the worker reads and writes the new `media_decode_deferral` table), then start `figure-render` and run `media` from the new image.

Start `figure-render` beside `decoder-dispatch`. It is the supervised consumer that renders the pictures agents attach to questions, under the media worker's runtime file and with read-only access to the dispatcher's endpoint, and it sweeps their retention. Apply migration `0038` before starting it, then refresh the grants of the media, API and coordinator roles, and of a separate `media:gc` login if the installation has one, the way they were provisioned, since the migration adds the figure tables they read and write; without them, questions with pictures stay "Preparing picture…".

An installation with both the media and runner overlays also layers `host-runner-media.compose.yaml`, which gives the session coordinator read-only access to the dispatcher's endpoint and the same pinned decoder image. The stage profile's image tools (`inspect_region`, `match_logo`, `preview_images`) run only through the dispatcher: a coordinator without the endpoint refuses them, and never launches a decoder itself.

Run `tests/decoder-dispatch.sh` from this directory inside a disposable Linux engine with the app, dispatcher and decoder image names as arguments. Pass the previous app and dispatcher images as the fourth and fifth arguments to exercise rolling upgrade and downgrade. The smoke test renders a synthetic image through the socket and checks refusal of a different image. It requires no stored evidence or inventory connection.

Run `tests/host-replacement.sh` with the dedicated VM name, candidate app image and previous schema-compatible app image to exercise replacement on one installation. It creates an independent Compose project and removes only its synthetic database and blob volumes. The test checks that the two kernels have distinct boot IDs, Lima exposes no host filesystem mount, the API rejects a foreign origin, and its restricted login and retained blob survive replacement.

### Optional manual Apply service

Include `host-apply.compose.yaml` only for an installation with the existing owned-disposable target and separately provisioned Apply roles. Set `INTAKE_APPLY_CONFIG` to an owner-only runner configuration readable as UID 1000 inside the container. Use `/var/lib/intake/apply` for its gate root and `/var/lib/intake/blobs/store` for its optional attachment source. The service keeps gate evidence in its own volume and mounts blobs read-only. Its fake target must be reachable on the deployment namespace's loopback address. The API and coordinator do not receive its credential. The Apply entrypoint validates the existing target, role and configuration restrictions at startup.

To upgrade an installed Apply service to a build with migration `0065`, stop `apply` and confirm its runner and any writer child have exited. Let `provision` apply the migration, then run the trusted upgrade step once with `INTAKE_EARLIER_WRITER_EXITED=1` and the `apply-upgrade` profile, for example `docker compose --profile apply-upgrade run --rm apply-upgrade`. It refreshes the runner and apply roles' grants and names the runner's own gate as its target's claim location. It prints `retained_apply_bound`, or `retained_apply_not_retained` for a deployment provisioned after the migration. Without the confirmation it refuses (`earlier_writer_exit_unconfirmed`), as it does while the gate still holds a writer claim (`earlier_writer_still_claimed`). Until it has run, Apply refuses to write (`claim_location_unbound`). Then start `apply` from the new image and keep its runner configuration, since nothing stops the earlier build from writing from another gate. The claim location is bound by path, so `apply`, `apply-upgrade` and whatever later runs the effects switch must mount the same `apply-gates` volume at `/var/lib/intake/apply`; never mount another volume or a copy of it there.

### Qualification, restart and troubleshooting

On the Pi, finish image import and digest verification before starting agent sessions. Drain the dedicated VM before running the restart fixture. From this directory run `tests/guest-restart.sh` with the dedicated VM name, candidate runner image and compatible previous runner image. It changes the VM boot ID, reads the persisted terminal journal with both images and refuses repeated execution. The host Compose project continues running during a guest reboot.

For concurrent cancellation qualification, build the runner Dockerfile's `controlled-lifecycle` target with the same app and tools image arguments as the personal target. Load it into the dedicated VM. Run `tests/dispatch/smoke.sh` with `INTAKE_TEST_VM_LIFECYCLE=controlled`, the VM name, controlled runner and host app image. The fixture opens two paired relays. One worker starts Chromium in its own guest container and deliberately outlives transport loss. The application cancels it, checks capability revocation and confirms its sibling is still running, then lets the sibling finish. This target uses synthetic sessions and requires no linked account.

#### Turn lifecycle scenarios

Four more modes of `tests/dispatch/smoke.sh` check how turns are admitted, gated and cancelled on a real VM. Each mode runs from the checkout (not with a host app image), on the runner target it names, and refuses an image whose `bench.fixture-target` label differs. Build each target with the same app and tools image arguments as the personal target, load it into the VM, and run one mode at a time with `INTAKE_TEST_VM_LIFECYCLE=<mode>`, the VM name and the image:

| Mode | Runner target | What it shows | Deadline per step, whole mode |
| --- | --- | --- | --- |
| `capacity` | `controlled-lifecycle` | With the VM's turn capacity the lowest limit, an extra session stays queued with no slot claim committed at any point of its invocation (a trigger logs every claim); with the relay's lanes the lowest, it claims and is requeued with no command recorded. Each case's control lifts its limit and must see the case's first assertion fail. | 900 s, 2,400 s |
| `admission` | `controlled-provider` | A CLI that never answers `initialize` within the 45 s admission bound is requeued for each counted retry, then fails with `agent_admission_timeout`; one slow only once finishes on its retry; a second turn starts no guest while the first is held at its `initialize` reply, nor while it is admitted but holds its start report, and starts one only after that report reaches the coordinator and before the gate's own hold on the first turn would end. Each witness belongs to the second turn: its lane's `go`, seen by a pass-through in front of the coordinator, and the guest the relay's `guest_launch` line names for that lane. The bypass run (`startupHoldMs: 0`) must start one early. | 1,200 s, 1,800 s |
| `gate-cancel` | `controlled-provider` | A turn held at the startup gate behind a sibling held at its admission reply settles `cancelled` within 10 s of the cancellation request, with no lane started for it and no command recorded. The bypass run must start its lane and create that launch's guest. | 420 s, 900 s |
| `greeting-cancel` | `controlled-greeting` | A turn cancelled while its guest's peer is held before greeting, with its peer, worker and egress each started and none exited (from the engine's event log, by container ID), has those three containers destroyed within 10 s of the cancellation request, well inside the 45 s peer wait. | 420 s, 600 s |

Each step runs under its deadline and a stall watchdog that ends it after `INTAKE_TEST_VM_STALL` seconds (150 by default) without output. Every step sets `INTAKE_TEST_VM_CONTROL` to `0` or `1` itself, and each case prints which assertion it ran (`smoke: assertion normal passed: <case>` or `control`). A step fails unless its log shows each case it names passed with the assertion it asked for, so a name pattern that selects nothing, a case skipped for the wrong mode or a control flag inherited from the shell cannot pass.

The whole mode runs as one process group under the mode deadline (`INTAKE_TEST_VM_MODE_DEADLINE` overrides it); every relay and step stays in that group, and a step past its own deadline is ended with its descendants. The group's ID is taken in a section where `HUP`, `INT` and `TERM` only mark the run as interrupted, so cleanup cannot start between the launch and the registration; the run exits on the signal once the ID is recorded. `INTAKE_TEST_VM_SIGNAL_PROBE` (`allocation`, `launch`, `step` or `cleanup`) sends the run `TERM` inside the named gap, to check this. Helpers' temporary files (pairing's staging directory, each test's directories) go under the run's state directory (`TMPDIR`), so they are removed with it even when a helper is killed first. Cleanup is installed before anything is allocated, runs on every exit, ignores further signals and works to one absolute deadline (`INTAKE_TEST_VM_CLEANUP`, 180 s by default) that covers every command in it, local removal included. Each command runs in its own process group with its output going to a file, and the group is killed when the command ends or the deadline passes: it stops the run's process group, removes this run's guest containers by the run IDs its relays launched, its pairing directory and its database container, then checks each is gone. A command reached after the deadline does not run and counts as unconfirmed. Anything left, or a check that cannot run, fails the run and prints the run's ID, its local directory (kept), pairing directory, database container and guest launches.

The modes use an isolated pairing directory under `/tmp/bench-pair-<id>` in the VM. `admission` and `gate-cancel` copy an inert sentinel Claude credential into it, made with the credential store helper; no real account or token is read. The fake CLI reads its delays and holds from `fake-session.json` in its session directory, which the tests write before the turn starts.

Every mode of `smoke.sh`, the default and `controlled` modes included, starts nothing in the VM's other containers, such as the personal `bench-claude-*` and `bench-codex-*` services. The run first lists the VM's containers. If it holds any besides guests, status and catalogue forwarding is turned off (`INTAKE_VM_STATUS_FORWARDING=0`), so its relays carry turns only; a run that asks for forwarding (`INTAKE_VM_STATUS_FORWARDING=1`) is refused with a message naming the containers before anything is paired or started. The four scenario modes turn forwarding off whatever the VM holds. After the listing, every `limactl` call the run, its relays and its tests make passes a guard on `PATH` that refuses any `docker exec`, an argument that is exactly the name of a container the VM held before the run, or an argument that starts with the personal pairing directory, and the run fails if it refused anything. The guard reads whole arguments only: it does not look inside a `sh -c` script or inside an option such as `--volume=…`. Because it refuses every `docker exec`, a run whose relays forward provider status fails on any VM, including a dedicated one: the `controlled` mode on a VM with no other containers, and any run with `INTAKE_VM_STATUS_FORWARDING=1` ([#477](https://github.com/MitchReyno/InvenTree-Importer/issues/477)). Two kinds of call go to Lima directly, each with a fixed command: the inventory that feeds the guard (`docker ps -a --format '{{.Names}}'`, read-only; a run whose inventory fails stops) and cleanup's own calls, which list `bench-tool-` containers, remove only those named after this run's launches, remove this run's pairing directory and check both are gone.

The capacity cases need a VM whose turn capacity is exactly 3: the VM-capacity case needs it below 4 (the tests' session limit) and the relay-lanes case above 2 (its lanes). A 4 GiB VM reports 3. They don't show how much memory real provider turns use; `tests/measure-turn-memory.sh VM [interval] [samples] [deadline]` samples each turn container's `memory.peak` and `memory.current` and the VM's `MemAvailable` during any run, read-only. A sample that takes longer than its deadline (30 s by default) is stopped with everything it started, and the sampler exits 124.

- **Offline runner.** Check the selected Lima instance, host loopback coordinator port and matching pairing directories. Start one relay per provider route; it carries the route's simultaneous turns. A turn that finds every connection busy goes back to the queue. A turn whose route has no relay connected fails: a subscription turn without tools with `agent_login_required` (sign in), and any other turn with `agent_vm_unavailable`. A turn that did get a connection, on any route, a subscription one included, fails with `agent_vm_unavailable` if that connection closes before its command is sent: the relay was running, so check the VM and relay rather than the sign-in. A guest login failure needs a sign-in instead. A guest launcher still running 60 s after its connection closed (20 s while the relay stops) is stopped and the turn keeper is asked to stop its run, logged as `guest_teardown_overdue`; that request confirms nothing to the coordinator, so the coordinator keeps the turn's slot until the guest's removal receipt arrives.
- **Browser fails to start.** `browser-policy.sh` installs the packaged Chromium seccomp policy in the guest directory. The worker needs a writable temporary profile and enough PID and memory capacity.
- **A web request returns 403.** `X-Bench-Refusal` names the reason. Public pages are off unless the turn's sealed setting turns them on. A protected hostname that fails to resolve refuses public hosts for the rest of the turn; check `INTAKE_AGENT_PROTECTED_ORIGINS`.
- **Interrupted turn.** Preserve the original lineage, attempt and journal. Only an exact terminal record or, for a cancelled tool turn, a matching worker-removal receipt can settle the bridge recovery check. Restart the matching relay and inspect the retained attempt. A coordinator restart releases a slot whose removal receipt the guest confirms; preserve other uncertain slots through the application's interruption workflow.
- **Credential management unavailable.** Restore the management tunnel and check configuration status. Explicitly repeat a credential change only after checking its acknowledged revision. For ChatGPT, enable device-code sign-in in the operator's security settings and start a fresh challenge after an expired or denied one.

The qualification exercises two simultaneous controlled turns on each installation. The configured worker ceilings are 640 MiB for the tool worker, 256 MiB for its paired supervisor and 64 MiB for its provider tunnel. Chromium shares the worker's 128-task limit. VM memory and deployment load determine available headroom for real sessions. The physical qualification measurements and tested image identities are recorded on the deployment PR.

### Guest memory

`guest-memory.sh` runs `tooling/deployment/guest/memory.sh` as root in the guest. It is safe to run again, and `pnpm vm:setup` and `pnpm dev` run it whenever the guest's installed copy (`/usr/local/sbin/bench-guest-memory`, moved into place only after a successful run) differs from the checkout's. It sets up:

- **Compressed swap:** a zram device of half the VM's memory, lz4, at priority 100, recreated at every boot by OpenRC's `local` service. A worker over its memory ceiling, or a VM short of memory, swaps idle pages instead of having a process killed. Each container's swap allowance equals its memory ceiling, because the containers set `--memory` without `--memory-swap`. Swap doesn't change the turn capacity, which is computed from `MemTotal`.
- **Swappiness 100** (`/etc/sysctl.d/90-swap.conf`): zram swap-in costs CPU, not disk reads, so idle pages are swapped in preference to dropping file cache.
- **A memory-pressure log:** the `mem-pressure` service appends one line every 10 s to `/var/log/mem-pressure.log`, which rolls over to `.1` at 20 MiB. Each line has the VM's pressure stall averages, swap-in and swap-out counters, `MemAvailable`, `SwapFree` and zram's original and compressed sizes, then each container's `full` pressure, swap in use and `oom_kill` count. Read it with `limactl shell "$vm" tail -f /var/log/mem-pressure.log`.
- **`psi=1` on the kernel command line** in `/boot/limine/limine.conf`. Alpine's `virt` kernel builds pressure stall information but leaves it off, so the log reads `psi:off` until the VM next restarts.

Sustained swap-in, or a `full` average above about 5 %, means the working set doesn't fit and the VM needs more memory rather than more swap.

### Sizing the agent VM

The coordinator runs at most as many VM turns at once as the VM holds at their ceilings, whatever **Sessions at once** says. Each turn's guest reports the VM's total memory (`MemTotal`) in its greeting. The coordinator keeps 768 MiB for what always runs (Docker, each provider's egress and management containers, Claude's catalogue container and the kernel) and divides the rest by a tool turn's 960 MiB (`intake-server/src/agents/shared-vm/turn-capacity.ts`). Sessions past that stay queued; they don't fail. Until a guest has reported, and with a runner image older than this build, the VM is taken to hold one turn. The coordinator logs `vm_turn_capacity` with the memory and turns whenever they change.

One turn at a time starts on the VM: its containers and provider CLI start, and the next turn's start waits until the provider has accepted the session (at most 120 s per start). Turns that have started run side by side. A Claude CLI that takes over 45 s to accept the session's setup (Codex's start has no such deadline) is tried again as a new turn, twice, and then the session fails with "The provider CLI didn't start in time."

| Machine | VM CPUs | VM memory | Turns at once | Notes |
| --- | --- | --- | --- | --- |
| Mac (development, `pnpm vm:setup`) | 4 | 4 GiB | 3 | The Lima template's size |
| Raspberry Pi 5, 8 GB | 3 | 4 GiB | 3 | Leaves about 4 GB and one core for InvenTree, PostgreSQL, the intake server and its workers, and the media decoder's one 1 GiB slot |
| Raspberry Pi 5, 4 GB | — | — | — | Don't run parallel VM agents: a 2 GiB VM holds one turn, and the rest of the stack needs the remaining 2 GB |
| Any VM of 2 GiB | 2 | 2 GiB | 1 | The previous template's size |

`pnpm vm:setup` gives an existing development VM the template's size: its CPUs and memory, and a disk of at least the template's 20 GiB. One runner image takes about 5 GB in the guest's Docker, and a refresh holds the old image until the services move to the new one. Lima can only grow a disk, so a larger one is kept. Lima changes the size only while a VM is stopped, so setup resizes a stopped VM before it starts it, and leaves a running one at its size with a line saying how to apply the template's: stop `pnpm dev`, run `limactl stop <vm>`, then run `pnpm vm:setup` again. For another VM, stop it and run `limactl edit --tty=false --cpus=N --memory=M --disk=G <vm>`.

### Evidence delivery mode

Set `INTAKE_VM_EVIDENCE_DELIVERY=file` in the development environment to return temporary file paths instead of inline images from `fetch_evidence` inside tool-capable VM sessions. Restart `pnpm dev` to apply it; the managed launcher refreshes an outdated runner image. For manually managed installations, rebuild/load the runner image and set the variable on each tool-capable provider relay before restarting those relays. An existing turn keeps its selected mode.

File delivery is the default, including for an empty value. Explicit `inline` keeps the inline image and local file. Other values are refused. Both Claude and Codex receive the setting. Tool-less and direct native sessions retain their existing delivery. The setting controls representation. It does not change evidence permission. File delivery does not apply the 8 MiB run image budget; inline delivery does.

The development launcher forwards the selected mode to the session coordinator as well as the relay, because the coordinator decides the budget before the guest writes the file. A deployed coordinator needs the same `INTAKE_VM_EVIDENCE_DELIVERY` value as its relays. Unset on a coordinator that has a VM bridge means file, matching the relay default. Set `inline` on the coordinator too, or it will treat the images as files and stop applying the budget while the relay still inlines them.

File mode verifies and saves the same image bytes and returns citation metadata and a local path, with instructions to open it through the provider's image/file tool, and not to load it into a script or image library. The path lasts only for that turn; a later turn must fetch again. Photo-view history still means prepared for delivery, not confirmed visual inspection. File mode avoids base64 image data in the response the model sees. One tool reply still has to fit the evidence frame, and a provider image-view notification can still be too large for that provider.

Set `INTAKE_VM_EVIDENCE_IMAGE=original` in the development environment or the deployed coordinator environment to send whole JPEG and PNG photos byte for byte, including embedded metadata. The default is `preview`. Restart the coordinator to apply. Both settings support file and inline delivery. In inline delivery, an original that exceeds the remaining 8 MiB run budget returns metadata only. File delivery sends that original as a path without applying the budget. In `original` mode the VM relay sets no frame limit on an evidence reply; the 20 MiB upload limit bounds an original, whose reply is then at most about 27 MiB of base64. The paired supervisor holds that reply several times over while forwarding it, within its 256 MiB ceiling (#444). In `preview` mode an evidence reply keeps its 12 MiB frame. Regions and PDF pages use the bounded preview.
