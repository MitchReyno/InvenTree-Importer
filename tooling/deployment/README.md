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

Smoke refuses to run until the VM's [turn keeper](#turn-keeper) is installed and open. `pnpm vm:setup` does both on the managed VM. On a fresh dedicated VM, install it once with the loaded image, then open it:

```sh
digest=$(limactl shell --workdir=/ "$vm" sudo docker image inspect --format '{{.Id}}' bench-intake-runner:controlled | cut -d: -f2)
marker=$(cat tooling/deployment/keeper/* | shasum -a 256 | cut -d' ' -f1)
tooling/deployment/bridge/turn-keeper.sh "$vm" /var/tmp/bench-qualification bench-intake-runner:controlled "$digest" "$marker"
limactl shell --workdir=/ "$vm" sudo bench-turn open "$digest"
```

The smoke script starts disposable PostgreSQL and issues disposable pairing certificates. It calls the application's Processing HTTP route, lets DBOS deliver each command, and checks retained provider session IDs and MCP status events for Claude and Codex. A separate scripted session submits a proposal, asks a question and resumes after the answer. When testing from the checkout, it requires the pinned Node runtime and installed pnpm workspace dependencies.

For the relay, run `node tooling/deployment/bridge/relay.mjs VM PORT GUEST_DIRECTORY IMAGE` where the coordinator's loopback listener is reachable. The operator-side relay requires Lima management access. Each relay carries up to `INTAKE_VM_RELAY_TURNS` turns at once (1–8, default 8), each in a bounded, network-disabled container in the shared VM reusing its guest session storage. The VM's turn keeper (below) creates and removes every turn container; the relay only asks it to. It starts no guest until a turn needs one: each lane connects to the coordinator and offers itself with a line naming its provider, sign-in method and kind (`bench-lane/2 claude subscription tools`, or `bench-lane/2 none none plain` for the general relay), and the coordinator answers with a start line when a turn or a check of that route needs a connection: `go default` for the route's guest default, `go <version>` for one credential version, or `go probe` for a guest that mounts no credential and only answers checks. The relay reads the whole start line even when it spans packets. It refuses an invalid line and forwards any bytes following a valid line to the guest connection. It then starts the guest on that connection, passing the selector to the turn keeper, and offers its next lane, so an idle relay holds no containers. Each guest is started for one turn or check, which alone may use it. Each start is logged on standard error as `{"event":"guest_launch","run_id":…,"lane_port":…,"selector":…}`. The lane port is the connection's local port, which the coordinator sees as the peer port. Use the run ID to find the containers for that lane. A plain lane uses `bench-turn-<run>`. A tool lane uses `bench-tool-<run>` for the worker, `bench-tool-<run>-peer` for the supervisor and `bench-tool-<run>-egress` for egress.

A tool turn waits up to 45 seconds for a guest connection and a plain turn waits up to 15 seconds. After a guest greets, the coordinator closes its connection if it remains unclaimed for 30 seconds. If the connection closes before greeting, the coordinator holds new starts on all routes for 30 seconds to allow cleanup. The relay does not report when the containers are gone. If no guest greets before the wait expires, check that the runner image is available.

A relay and coordinator from this build must be deployed together: an older coordinator refuses the offer line, and the relay retries it every 500 ms. This coordinator refuses an older relay's `bench-lane/1` offer or a guest that greets on a started offer without its lane, logging `vm_lane_outdated` once per route. A turn guest that connects without an offer is refused without that warning. In all three cases the turn waits as for a VM that isn't ready. The guest directory contains `guest/` for the pairing files and `sessions/` writable by UID 1000. Keep it private inside the VM. `INTAKE_VM_STATUS_FORWARDING=0` stops a subscription relay carrying its provider's status, credential command and catalogue connections (below), so it starts nothing in the provider's containers and the intake API's credential routes cannot reach the guest; the default, `1`, carries them. The ordinary relay supports offline controlled execution. The personal subscription and tool-worker sections below configure the selected account and guest egress services.

To exercise the trusted app in its host Docker image as well, pass the app image as a third argument to the smoke script. It shares only the disposable database's isolated network namespace. For that topology the relay accepts a fifth argument, the coordinator container name, and uses a fixed loopback byte pump inside that container. Host Docker management remains outside both the coordinator and the guest.


### Turn keeper

`bench-turn-keeper` is the only caller that creates or removes turn containers in the VM. It runs on the VM's host under OpenRC, not in a container, because it restarts Docker after a crash. Its code is in `keeper/`, and `bridge/turn-keeper.sh VM GUEST_DIRECTORY IMAGE DIGEST MARKER` installs it; `pnpm vm:setup` and `pnpm dev` run that for you.

- **Launches.** The relay runs `bench-turn launch RUN ROUTE KIND DELIVERY GUEST_DIRECTORY IMAGE SELECTOR` in the VM for each turn or check, with the selector its start line named (`default`, `probe` or a version ID). The keeper journals the run to disk, creates its containers (the guest container, or the tool worker, its egress and its peer), and the client attaches the relay's connection to the guest with `docker start -ai`. The client holds its keeper connection for the whole run: when it ends or dies, the keeper removes every container of the run.
- **Stops.** `bench-turn stop RUN` removes a run from any connection; the relay's overdue path uses it. The keeper retries a failed removal until Docker lists none of the run's containers. It then writes the tool worker's digest-checked `.reaped` receipt and a removal record, `runs/RUN.removed`, kept for seven days, before it clears the run from its journal.
- **Credential versions.** When the keeper journals a run, it resolves its selector once: `default` reads the route's guest default from that kind's `store.json`, and a version ID names that version. It mounts that one version and nothing else of the route's credentials, and tells the guest's containers what it resolved (`INTAKE_VM_RUN_ID`, `INTAKE_VM_LANE_SELECTOR`, `INTAKE_VM_CREDENTIAL_VERSION`, `none` for no version, and `INTAKE_VM_CREDENTIAL_MISSING`), which the guest greets with. A named version that is missing or retired, or a default of none, mounts nothing and is reported missing; the coordinator then settles the turn as waiting for sign-in without sending it. A `probe` run mounts no credential; instead its guest gets the keeper's `runs/` directory read-only at `/run/keeper-runs` (the directory is mode 0711 and each record 0644, so a run's record is read only by its known name), and answers a check of an earlier run from that run's removal record and the journal the run's command left. The route's own credentials are mounted as follows: Claude's token read-only at `/run/claude-token`, or Codex's sign-in home read-write at `/run/codex-state/account`, with the thread store bound over its thread paths. A second socket, `/run/bench-turn-keeper-retire/retire.sock`, answers only `retire` and `release`, and only the credential management containers mount it. A delete retires its version first, which the keeper refuses while a journaled run names it; a retired version is never mounted until released, across restarts.
- **Admission.** The keeper refuses every start while closed. `bench-turn close` closes it; `bench-turn drain MS` waits up to that long for runs to end, stops the rest and answers only once the journal is empty; `bench-turn open DIGEST` opens it only for the runner image digest it was installed with. An install leaves it closed, so it is closed only while a refresh runs: `pnpm vm:setup` reopens it as its last step, and `pnpm dev`'s refresh reopens it once its relays run. Before either reopens it, and before `pnpm dev` starts relays on services it reuses, each credential management container must show its process has finished its start-up credential import and serves: the process writes `/tmp/bench-status/ready` to its private tmpfs, so the file is always the running process's. A container not ready within 120 s fails the step with `vm_guest_service_not_ready` and admission stays closed. A start names its own guest directory and image, so relays started by hand and a qualification run's relays launch through the same keeper; `tests/dispatch/smoke.sh` refuses to run while it is closed.
- **Crash recovery.** A keeper that starts with runs in its journal first ends any `docker create` or `docker run` the old keeper left running, then restarts Docker before it answers anything. So a create or a remove that was in flight can't finish later. It then removes and records each run. A create call that ends without Docker's answer is treated the same way: the run's removal restarts Docker before it trusts an empty container list. A removal that hasn't confirmed its containers gone within 60 s, whatever held it (a hung `rm`, a failing listing, a stalled Docker), gets the same restart, and a result from before a restart is retried, never acted on. The Docker restart ends every running turn on the VM. A restart can cut off the reply even after the guest has recorded a result. Follow [Lost turn acknowledgement](#lost-turn-acknowledgement) to check what the coordinator can confirm. Every run admitted before the restart makes no further Docker call and gets no successful start answer, and is removed after it, so even a container its launcher starts late is ended. The keeper refuses new starts with `docker_recovering` until it is done. Every Docker call is killed with SIGKILL at its deadline, because `docker run -d` passes SIGTERM to its container instead of exiting. Each tool run's working directory lives under `/var/lib/bench-turn-keeper/turns`. The guest syncs its reap claim there before the worker acts, so a receipt still due survives a guest reboot. A receipt that fails to write, or a directory that fails to go, is retried rather than dropped.
- **Fresh boot.** After starting a stopped VM, the launcher sends full container IDs to `bench-turn sweep`. The launcher and keeper both read the kernel's `btime` from `/proc/stat`. The keeper rechecks each turn name, state and creation time and removes only stopped containers created strictly before that timestamp, by ID without forcing removal.
- **First upgrade to install claims.** Before switching checkouts, let all earlier setup processes and their guest installers finish, including any left by a force-quit launcher. Older installers cannot check a new owner's claim.
- **Refresh ownership.** Even a start that reuses the keeper takes the guest install lock. It replaces only the owner its host observed. If the owner changes, a delayed shell cannot overwrite it. The installer checks the claim under the install lock. Claim replacement also waits for the keeper's admission lock. The keeper checks each managed open, close or drain request against the claim under that lock and holds it until the request finishes, even if the client times out. A superseded request fails with `install_superseded`. Manual commands take the same admission lock.
- **Install.** `install.sh` is safe to rerun after an interruption: it starts an installed keeper that isn't running, so it recovers its journal, before closing and draining it. A keeper that can't be started or doesn't answer is fenced as on a first install, by restarting Docker and removing every turn container. Installs hold a file lock in the VM for their whole run, each with its own staging directory. The code marker is published only once the keeper answers. The host takes the keeper as current only when it answers. `pnpm vm:setup` closes and drains a current keeper too, before later steps change policy or services. `bench-turn status` shows admission and the journaled runs. The keeper logs to `/var/log/bench-turn-keeper.log` in the VM.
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

A runner image that changes the guest needs the image refreshed, and the provider scripts run again so the management containers restart on it with the pairing mount. Managed `pnpm dev` rebuilds the image and reprovisions the containers; with `INTAKE_VM_MANAGED=false` it only warns that the image is stale, so run `pnpm vm:setup`. For another installation, follow the [version-switch order](#guest-bundles-and-matched-versions): drain and stop the relays first, then load the new image and rerun `personal-claude.sh` and `personal-codex.sh`, then start the relays from the matching checkout. Until then, an image older than the status read reads as unknown (`guest_outdated` or `service_unavailable`), and one without the paired command endpoint refuses credential changes (`credential_guest_outdated`). An image that has both keeps answering, but its management containers from before the browser-facing listener was removed keep serving that listener inside the guest until they are replaced. Their mounts changed, so managed `pnpm dev` and `pnpm vm:setup` replace them; another installation reruns both provider scripts.

An attempt sealed with an effort (the agent settings save one per step and per provider) needs a runner image from a build with migration `0042`: an older guest refuses its manifest, and the turn fails before the CLI starts. Apply the migration and refresh the API and coordinator roles' grants before starting the new build's API and session worker. Attempts on Default carry no effort and run on either image.

Likewise, an attempt sealed with a step's instructions (saved in Settings › Agents for Examine, Research or Images) needs a runner image from a build with migration `0045`: an older guest refuses its manifest, and the turn fails before the CLI starts. Apply the migration and refresh the API role's grants before starting the new build's API and session worker, and refresh the runner image. Attempts of a step without instructions run on either image.

Migration `0068` adds `agent_session_raw_output`, where the session worker keeps each turn's raw output. Reads stop showing a record 14 days after capture, and an hourly sweep deletes it after that. Apply it, then refresh the coordinator and API roles' grants the way they were provisioned, before starting the new build's API and session worker: the coordinator stores and sweeps records, and the API role reads them for the Raw output dialog, which says raw output is unavailable right now without its grant. The coordinator role's grants also set that role's two parameter-logging limits to `0`, which needs a superuser; a provisioner without that right still grants the rest and logs `raw_output_parameter_logging_unset`. If its startup check finds a stored value could be logged (either limit isn't `0` for that role or its database, `auto_explain` or pgAudit is loaded, or an encoding isn't UTF-8), the worker logs `raw_output_logging_unsafe` at start and stores no raw output, though it still sweeps old records while its raw output connection stays open.

When the earlier verify-only Apply runner and the stage writer share database roles, budget eight connections for their runner role and eight for their Apply role. With the session worker on the same scheduler role, allow twenty scheduler connections for the three processes, including SDK listeners and startup probes. The owned-fake development setup raises lower role limits when it activates the stage writer.

The session worker opens one connection more than builds before raw output was kept, for raw output's store and sweep, and holds every connection open from startup rather than only while busy: the coordinator role's four for turns and one for raw output, the writer role's four when `INTAKE_AGENT_WRITER_DATABASE_URL` is set, and the scheduler's four (three system, one client). That is thirteen held at all times, or nine without the writer. Size the server's `max_connections`, net of its reserved slots, and any `CONNECTION LIMIT` on the database for those plus the API's and every other client's: the startup check counts only the room left when the worker starts, not connections the API opens later. Before starting it, raise the coordinator role's connection limit to at least five (`ALTER ROLE … CONNECTION LIMIT 5`); leave a higher or unlimited one as it is. A worker whose role, database or server has no room for that connection logs `raw_output_connection_unavailable` at start and runs no raw output work until it restarts with room; its turns are unaffected. A worker that loses that connection while running, for example to an idle disconnect, logs `raw_output_disabled` and stops storing and sweeping until it restarts. Reads still hide records past 14 days, but their rows stay in the database until a restarted worker's sweep deletes them, so restart the session worker after that event. Archives keep the table without its rows.

Migration `0075` adds `agent_vm_drain_fence`, which every database-backed start of the API and the session worker reads before it serves or claims anything. Apply it, then refresh the coordinator and API roles' grants the way they were provisioned, before starting the new build's API and session worker: a role without the grant refuses to start with `permission denied for table agent_vm_drain_fence`, even when no fence is set.

Migration `0049` adds `agent_session.startup_timeouts`, which the coordinator's runner role updates in every turn's settlement. Apply it, then refresh the coordinator role's grants the way they were provisioned, before starting the new build's session worker: without the grant, every settlement is refused and its slot stays held. Deploy the relays, the coordinator and the runner image from the same build, since the relays' lane offers need this coordinator.

### Model lists from the guest

The session worker reads each signed-in provider's model list in the guest, without a turn, and serves it at `GET /api/v1/agents/models`. The read is served on a private catalogue socket, and the subscription relay carries two connections for it beside the status one, so a read of several seconds holds neither a status read nor the worker's sign-in check.

- **Claude:** a third container, `bench-claude-catalog`, reads Anthropic's `GET /v1/models` with the token version the request names, as a Bearer credential, and starts no CLI. Like a turn container it has no network, only the Anthropic-only egress socket, which its `fetch` reaches through `NODE_USE_ENV_PROXY`; it mounts the token versions and the egress directory read-only, with the pairing identity. A refused token (every 401 or 403) reads as signed out. Apply migration `0047` before starting the API and session worker from a build that records it, and reload open app tabs afterwards, since an older page refuses a catalogue answer with the new state. Apply migration `0047` before starting the API and session worker from a build that records it, and reload open app tabs afterwards, since an older page refuses a catalogue answer with the new state; the guest image is unchanged.
- **Codex:** the management container runs app-server `model/list` under the shared account lock turns take, through its Codex egress, as its account checks do.

Neither read sends a user message or starts a paid turn. The guest's API-key routes have no key, so those modes keep the built-in list.

### Credential commands from the guest

Each subscription relay also carries one connection for its credential process's command socket (`/tmp/bench-status/command.sock`), beside the status and catalogue ones. The intake API's credential routes reach the guest through it. A guest image older than the coordinator greets its command, catalogue and status connections with version 1 of their protocols; the coordinator refuses each, and the API reports `credential_guest_outdated` until it is replaced. Deploy the relays, the coordinator and the runner image from the same build.

Refresh the runner image and rerun both provider scripts after updating the intake server; managed `pnpm dev` does both. Until then a provider's read fails as `guest_outdated` (an older image) or `unavailable` (containers not yet restarted on the new one), and Settings shows the last stored or built-in list.

### Shared VM sessions with native tools

For the drain launch select `INTAKE_PROCESSING_PROFILE=shared-vm-agent/3` and `INTAKE_VM_AGENT_DRAIN=true` on the API and coordinator. After the drain, stop both children and switch to `shared-vm-agent/4` with the drain setting off. Run the current migrations and use matching app and personal runner images. The profile ID is sealed when a job is queued. A `shared-vm-agent/3` coordinator fails any retained `shared-vm-agent/2` attempt with `agent_profile_retired`, keeping its history; run that step again. The tool worker currently supports the two personal subscription routes.

The coordinator also needs `INTAKE_AGENT_PROTECTED_ORIGINS` in `INTAKE_COORDINATOR_ENV`: a comma-separated list of the absolute origins the app is served under and the InvenTree origins it reads or writes, such as `https://bench.example.com,https://inventory.example.com`. `pnpm dev` sets it automatically. The coordinator turns each origin into a protected host and sends them with every tool turn. Each turn's provider tunnel refuses those hosts, their subdomains and their public addresses. Without the setting, or with an origin it can't represent, the coordinator refuses to start with `session_agent_configuration_required`.

After provisioning pairing and provider access, install the guest browser policy and the [guest memory](#guest-memory) setup. There is no separate document reader: each tool turn's egress proxy enforces the turn's web policy.

```sh
bash tooling/deployment/bridge/browser-policy.sh "$vm" "$guest_directory"
bash tooling/deployment/bridge/guest-memory.sh "$vm"
INTAKE_VM_BUILTIN_TOOLS=1 INTAKE_VM_CLAUDE_SUBSCRIPTION=1 \
  node tooling/deployment/bridge/relay.mjs "$vm" "$port" "$guest_directory" "$runner_image"
```

For ChatGPT-backed sessions, start a second relay with `INTAKE_VM_CODEX_SUBSCRIPTION=1` in place of the Claude flag. Add the coordinator container name as the final argument for a containerized coordinator. Each relay carries several turns at once, as above. Each running tool worker has a 640 MiB memory ceiling and its paired supervisor has a 256 MiB ceiling. When the kernel kills a Claude CLI for memory, an upgraded guest and coordinator record the failed turn with memory exhaustion (`agent_memory_exhausted`) as its cause, not the provider. That needs a readable cgroup v2 `memory.events` in the worker whose `oom_kill` count rose, and the guest's final report reaching the coordinator, or, after a lost report, the guest's valid journal detail record (see [lost turn acknowledgement](#lost-turn-acknowledgement)). Otherwise the turn is recorded as a process failure, or, by an older coordinator or after journal recovery without that record, as a generic failed turn. The provider tunnel has a 64 MiB ceiling. The coordinator runs no more turns than the VM holds at those ceilings; see [sizing the agent VM](#sizing-the-agent-vm).

Agents use their native shell, file and image tools and provider web search; Claude sessions also have `WebFetch`. `curl` and `WebFetch` reach the web through the turn's egress proxy (`HTTPS_PROXY`). It always allows the provider's hosts. It allows public HTTPS hosts only when the turn's sealed policy turns public pages on, and only on port 443 to names whose every DNS answer is public and none protected. A refusal is `403` with the reason in `X-Bench-Refusal`. Public websites receive any data the operator or agent puts in a permitted URL.

For live qualification on an already linked test deployment, run the following for `provider=claude` and `provider=codex`, each with `web=off` and `web=on`, and each for `stage=research` (a lot session) and `stage=examine` (the batch-level session). The harness uses host Docker for a disposable PostgreSQL instance and Lima for agent execution. Run the cases one at a time: each starts a relay on `INTAKE_VM_PORT`, which defaults to 14319, so parallel runs need distinct ports. On exit the harness stops its relay and waits up to 90 s for it to finish its own teardown; a relay still running then fails the case, so the next one can't start beside it.

- **`web=off`:** the attempt seals public pages off. The harness stages a random image in a unique guest directory and checks the app status against its answer. It verifies the saved Python script and that the proxy refused a public page. Claude's `WebFetch` must fail too.
- **`web=on`:** the attempt seals public pages and datasheet guidance. The status must report a provider search result whose URL is on `ti.com`. Claude must also read a random recent RFC with `WebFetch` and save its title in the fixture. The harness reads that title itself, keeps it out of the prompt and requires the saved title to match it. The harness checks that `curl` downloaded the same RFC 9110 PDF bytes the host fetches, and that the proxy answered the `CONNECT` to a private address with its refusal.

```sh
bash tooling/deployment/tests/dispatch/live-tools.sh \
  "$vm" "$guest_directory" "$runner_image" "$coordinator_pair_directory" "$provider" "$web" "$stage"
```

### Guest bundles and matched versions

The runner image runs the guest from JavaScript bundles, not TypeScript source. Its `guest-build` stage runs `intake-server/scripts/build-guest.cjs`, which bundles `guest-main`, `tool-worker`, `credential-main` and `catalog-main` into `/app/intake-server/dist/guest/<entry>.mjs`, each with its source map. Every Node guest process starts as `node --no-experimental-strip-types --enable-source-maps dist/guest/<entry>.mjs`: the turn keeper's plain supervisor, tool worker and peer supervisor, the provider services and the runner's default command. The egress proxy stays `python3 /opt/guest-tools/guest-egress.py`. The build fails if a third-party package doesn't resolve from `dist/guest` or an output still imports a TypeScript path, and a guest that loads TypeScript anyway fails before it greets. The `controlled-lifecycle` target bundles its fixture worker in a `lifecycle-build` stage and copies it over `tool-worker.mjs`.

**Launcher and image from the same checkout.** The launchers (`relay.mjs`, the turn keeper, `personal-claude.sh`, `personal-codex.sh`) and the runner image must come from one checkout; mixed versions are not supported, and the launchers don't check the image. A bundle launcher on an image without `dist/guest` gets a guest that exits before greeting, which the turn reports as any failed start. An older launcher on a newer personal image still runs, because the image keeps `src` and `tsx`, but on a controlled target it would run the production source worker instead of the fixture.

- **Managed VM.** `pnpm dev` refreshes the runner when its digest changes, before it starts the relays, so the two match while one checkout drives the VM.
- **Unmanaged VM.** `pnpm dev` only warns that the image is stale, and the warning compares the host's image, not the one loaded in the VM, so no warning doesn't prove the VM is current. Switch versions in the order below, with `pnpm vm:setup` as the refresh step.
- **Standalone launchers.** Before restarting a manual relay or provider script, load the runner image built from the same checkout.

**One checkout drives a VM at a time.** Two checkouts share the VM's runner tag, and nothing yet stops a second checkout's `pnpm dev` or `pnpm vm:setup` from retagging the image under the first one's running relays; enforcing this is planned as `vm-checkout-ownership` (BI-039). Before another checkout, such as an older worktree, refreshes the VM, stop the first checkout's relays.

Every version switch on a VM, in place or across checkouts (a pull, a revert, a rollback or another checkout), follows one order:

1. Drain: start no new turns, and leave the relays running until the running turns settle.
2. Stop the relays.
3. Refresh or restore the runner image, and reprovision the provider services (`pnpm vm:setup`, or `personal-claude.sh` and `personal-codex.sh`).
4. Start the launchers from the matching checkout.
5. Confirm one turn.

Managed `pnpm dev` already does steps 2–4 when it restarts; the order matters when `pnpm vm:setup` runs beside live relays.

**Launch records.** Each launcher writes a `guest_launch` JSON line to its standard error, never its standard output, which carries a turn's TLS stream:

- `relay.mjs` writes one per guest it asks the keeper for, `role: dispatch`, with `run_id` and its lane's `lane_port`, and no container command.
- `bench-turn launch` writes one per container the keeper creates for the run, under the relay's `run_id`, as the keeper sends it just before its Docker call: `supervisor` on the plain route; `egress`, `worker` and `supervisor` on a tool route. Each has `name`, `image` and `args`, the `docker` arguments from `create` or `run` on. The keeper also writes each record to its own log. The relay forwards them into its own log. Join them to the dispatch record by `run_id`.
- `personal-claude.sh` and `personal-codex.sh` write one per provider service, under one `run_id` per run: `egress`, `credential` and, for Claude, `catalog`.

`launch-record.sh` builds the lines with shell built-ins only, since the VM has no Python, Node or `jq`.

**Timing.** The coordinator logs `vm_turn_acquiring` and `vm_turn_admitted` for each turn's wait for a connection, paired by `sample_id`, and `vm_guest_go` and `vm_guest_greeted` for each guest it asks a relay to start, paired by `launch_id`. Each has a monotonic `at_ms`. `vm_turn_admitted` names who started the guest (`started_by`) and whether it was already idle (`was_idle`); since each guest serves only the turn or check it was started for, an admitted turn's guest is always its own sample's (`this_attempt`) and never idle. A sample with no `vm_turn_admitted` is a miss. See the [agents architecture](../../intake-server/src/agents/ARCHITECTURE.md#shared-vm-session-driver).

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

Keep the previous image pair and its manifest, with the launcher checkout that matches them, until the replacement has completed a turn. The runner's launch commands change with it, so an image-only rollback would leave bundle launchers on a runner without bundles. For a rollback, drain active sessions, stop the coordinator and then the relays, verify the previous pair, and check out the matching launchers. Rolling back across credential versions (`save-agent-settings-together`) first needs `bridge/credential-rollback.sh VM GUEST_DIRECTORY IMAGE`, run from this release's checkout with this release's image. It closes and drains the turn keeper and removes both credential management containers. It converts only once Docker confirms both gone; a Docker listing that still fails after its retries, or a container still listed, stops it with admission closed. It then rebuilds `claude-store` and `codex-state/account`, threads included, from the guest defaults, which the older image reads. Reprovision the provider services from that checkout (`personal-claude.sh` and `personal-codex.sh`, which replace their containers), then restart with those two references and the same pairing, session and credential directories. The API and both agent workers refuse, when they start, a database whose migrations differ from their own, so an older one can't start on a database a newer build migrated; rolling back across a migration, such as `0040`, needs the database backup taken before it. The check runs only at start: it does not stop a process that is already running.

To roll out a build with a migration, drain and stop every process of the old build (API, coordinator and any other worker) before applying it. Stop the coordinator while its relays are still running, so its turns can settle, and stop the relays once it has exited. Then apply the migration and start the matching build.

Stop the agent workers of the old build before starting new ones even when no migration ships, and never run two builds' workers for one actor. A starting worker waits for a lost worker's claims and settlements still in flight only when those writes check the supervisor lock, which builds before this one don't (`intake-server/src/agents/supervisor-fence.ts`).

### Lost turn acknowledgement

If the bridge disconnects after dispatch, a live coordinator has up to 45 seconds, and never past the turn's own deadline, to check the original command on the same route. A probe starts no provider. It checks the same lineage, attempt, turn and command digest. If a probe disconnects, the coordinator can retry within the original deadline. A disconnect before greeting holds new starts on every route for 30 seconds. That cleanup time counts against the deadline.

- A matching terminal result received in time settles the turn as recorded, without replay.
- If the journal is absent or incomplete, a matching keeper removal record for the run can confirm interruption for a plain or tool turn.
- Without a conclusive reply, the slot stays held for a removal check. Even a recorded result can remain unconfirmed if the cleanup hold outlasts the deadline. Preserve the guest journal and inspect the retained attempt.

A failed turn's cause and provider error are kept beside the journal entry in a detail record (`<attemptId>-<turn>.detail`), which an upgraded guest returns with the recorded outcome to the probe and to a re-sent command when its coordinator sent its time left and the record's read fits the budget that leaves (below), so the turn settles as it would have from its final report. The journal file itself keeps the two lines every guest version reads, so a rolled-back runner image reads an upgraded guest's entries and ignores the detail record. An entry without a usable record, an older guest's or one whose record couldn't be written, settles from its recorded outcome alone, as before this change: `agent_login_required`, `resume_unavailable` and the tool-policy refusals keep their own results, and only `agent_turn_failed` becomes a generic failed turn, with no cause or provider error. An older coordinator's probe and re-sent command also settle from the recorded outcome alone: the guest reads the record only within the time the coordinator says it has left (`deadline_ms`), which an older coordinator doesn't send.

The record's I/O is optional and bounded on both sides: losing the record is an accepted outcome, and the record's I/O adds no wait inside the reserve kept for the report and trailer, and never drops or changes the outcome. A guest offers `deadline_ms: true` in its greeting, and an upgraded coordinator then sends the milliseconds its turn has left beside the command, and beside a terminal-outcome probe the time left before the earlier of the probe's 45 s and the turn's deadline. A removal-proof probe carries `requireReap` instead, and reads no record. The guest starts the record only after the entry's outcome line is synced, and waits for it at most 200 ms (`DETAIL_WRITE_BUDGET_MS`), and only while 1000 ms (`DETAIL_REPORT_RESERVE_MS`) for the final frame and any trailer it has still fits before both that deadline and the capture cutoff, before it sends its final report and any raw-output trailer it has. Without a deadline, or with none to spare, it doesn't wait. So when there is headroom to wait, the record, published well within 200 ms on healthy storage, is usually on disk before the report. With an older coordinator, which sends no deadline, or a failure inside the reserve, the guest can report while publication is still in flight even on healthy storage, and the record can then be lost in the background. When a tool turn's connection closes, the relay asks the turn keeper to stop the run; that is a request, not the removal. The keeper waits for the run's containers to finish being created, records the removal phase in its own journal, and only then removes the containers with `docker rm -f`, the supervisor among them. Where that removal, or a crash, leaves the entry depends on when it came:

- **Before the outcome line:** the entry has only its digest and needs reconciliation, as before this change.
- **After the outcome line, before the record's rename:** the entry is complete without a record, and the turn settles from its recorded outcome alone.
- **After the rename:** the record's bytes were synced first, so while the VM keeps running a next peer with time to read it (its coordinator sent its time left, and the read fits the budget that leaves) reads it at its final name and recovers its fields, even if the directory sync or the cleanup after it never ran; without that time it answers from the outcome alone. A VM crash before the directory sync can lose the name, and the turn then settles from its recorded outcome alone.
- **After the report was sent, with the record still publishing** (publication outlasted the wait it had, which is at most 200 ms and less, or none, near the host's deadline or without one): the record may be lost. If the coordinator received the report, this is the normal teardown after it, and nothing is lost but the record. If the connection dropped after the guest wrote the report but before the coordinator read it, the relay tears the guest down just the same, and the coordinator probes: with the record lost, it recovers only the recorded outcome.

A probe that reads a complete entry before its record is published also gets the recorded outcome alone. A probe or re-sent command reads the record for at most 200 ms (`DETAIL_READ_BUDGET_MS`), and only while 250 ms (`DETAIL_ANSWER_RESERVE_MS`) for its reply still fits before the host's deadline; with no such time, as for a late replacement peer or a coordinator that sends no deadline, it answers from the outcome at once without reading the record, and logs nothing. A read that runs out, including one whose I/O finishes after its deadline, or that the probe's ended wait cuts short, is logged as `turn_end_field_dropped` with field `detail` and reason `late`, and the answer is the recorded outcome alone. If the guest can't publish the record it logs `journal_detail_unavailable` with the failed step: `setup` when the temporary name can't be made or setup fails unexpectedly, `create` when the temporary file can't be opened, then `write`, `sync`, `close`, `rename` or `directory_sync`, or `oversized`. The entry is already complete. When writing or renaming the record fails, the entry has no record. When only the final directory sync fails, the guest removes the record, best effort, and recovery uses whatever is at the final name: a record the removal couldn't delete is still valid and gives the turn its fields. When the record is read, recovery keeps or drops each field on its own: a record that can't be used at all is dropped and logged as `turn_end_field_dropped` (field `detail`), and the turn settles from its outcome alone; a field the reader refuses, such as an unregistered cause, a provider error that isn't an object, or any provider error on a route with no provider (a synthetic session), is dropped and logged by itself, and the turn keeps the other field. A provider error the reader keeps is normalized as on a first report: an error kind the route's provider doesn't list becomes `unknown`, and an unlisted result type or an out-of-range HTTP status becomes null. Nothing is logged for that.

A probe that arrives while the original guest is still completing the entry, for example syncing its outcome line after the bridge dropped, and finds no removal record for the run, waits up to 12 seconds for it to finish, and no longer than the coordinator's own time left. The probe answers only an entry it has read as complete within that time. An entry it hasn't, even one finished just before the time ran out but read after it, needs reconciliation, and the probe gives up on time even when a read of the entry is stuck. With the run's removal record present, the journal can no longer change, so the probe reads it once without waiting.

Cancellation requires proof of removal. After an intake worker restart, the worker uses each held slot's recorded command to check removal through a relay. It releases the slot on confirmation and marks the session interrupted. An unconfirmed slot blocks startup with `agent_reap_confirmation_required` and logs the attempt and reason.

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

For the stage-profile cutover, keep the earlier Apply writer on its existing configuration during the VM drain. After all earlier VM work finishes and its held capacity is released, stop the earlier API, coordinator and Apply runner. Set `INTAKE_VM_AGENT_DRAIN=false` and select `shared-vm-agent/4`. Keep the same Compose project and `apply-gates` volume across the switch.

Place the existing runner configuration in the private directory mounted through `INTAKE_EFFECTS_CONFIG_DIR`. Point `INTAKE_EFFECTS_ENV` at a private environment file containing the explicit operations database URL for the disposable target. With the host and Apply manifests selected, run:

```sh
docker compose run --rm activate-effects --runner-config=/run/effects/config.json --actor="$INTAKE_ACTOR_ID"
```

For a retained `localhost` or `[::1]` inventory origin, also pass `--confirm-inventory` with the exact earlier origin. On success, point `INTAKE_APPLY_CONFIG` at the published stage configuration and `INTAKE_VERIFY_CONFIG` at its verify-only sibling. Restart the API, coordinator and Apply service, and run `docker compose --profile effects-verify up -d apply-verify` alongside them. On refusal, resolve the reported blocker before starting switched services.

To upgrade an installed Apply service to a build with migration `0065`, stop `apply` and confirm its runner and any writer child have exited. Let `provision` apply the migration, then run the trusted upgrade step once with `INTAKE_EARLIER_WRITER_EXITED=1` and the `apply-upgrade` profile, for example `docker compose --profile apply-upgrade run --rm apply-upgrade`. It refreshes the runner and apply roles' grants and names the runner's own gate as its target's claim location. It prints `retained_apply_bound`, or `retained_apply_not_retained` for a deployment provisioned after the migration. Without the confirmation it refuses (`earlier_writer_exit_unconfirmed`), as it does while the gate still holds a writer claim (`earlier_writer_still_claimed`). Until it has run, Apply refuses to write (`claim_location_unbound`). Then start `apply` from the new image and keep its runner configuration, since nothing stops the earlier build from writing from another gate. The claim location is bound by path, so `apply`, `apply-upgrade` and whatever later runs the effects switch must mount the same `apply-gates` volume at `/var/lib/intake/apply`; never mount another volume or a copy of it there.

### Designating a writable InvenTree

Designation gives one target authority to write to a real InvenTree server. Approvals write through it with `bench-effects-plan/4` (capability `inventree-effects/1`), from a runner whose configuration holds the `designated-inventree` profile, as `pnpm dev` sets up for the [local development InvenTree](../../docs/development.md#writing-to-the-local-development-inventree). The Apply service above still runs owned fakes only, so an external server has no packaged runner yet.

1. Create two InvenTree users: a writer with add and change on parts, stock, stock locations and purchase orders and view on part categories, and a separate reader. Only InvenTree API version 530 (InvenTree 1.5.0) is supported.
2. Put each user's API token alone in its own file, owned by the operator and readable by nobody else (`chmod 600`).
3. Run the command with the operations database URL in `INTAKE_OP_DATABASE_URL`:

   ```sh
   pnpm apply:designate --target=<target id> --origin=https://inventory.example \
     --confirm-origin=https://inventory.example --label='Bench stock' \
     --gate-root=<private gate directory> \
     --writer-token-file=<writer token file> --reader-token-file=<reader token file>
   ```

   An external origin must be HTTPS with no path, user or default port, and a lower-case DNS name or IPv4 host (`--confirm-origin` must repeat it exactly). The local development stack, `http://127.0.0.1:4320`, needs no confirmation. An origin another target already uses is refused (`designation_origin_in_use`).

4. Choose the gate directory. Its parent must exist. The gate itself must not exist yet, or be an empty directory holding at most an empty `witnesses/`, mode `0700`. A gate that holds anything else, such as another deployment's `activation.json`, is refused (`designation_gate_refused`), and so is a path another target's writer already uses (`designation_gate_in_use`).

   The runner checks that the gate and `activation.json` are owned by its own user, so run designation as the user the runner runs as. The command records the gate's real path as the target's claim location, and the runner must name exactly that path as `gateRoot`. The Compose files have no designation service yet. Under Compose, run the command from the app image as UID 1000 with a volume of its own, for example `designated-gates` mounted at `/var/lib/intake/designated`, and name a new directory in it such as `/var/lib/intake/designated/<target id>`. The runner for the target must later mount the same volume at the same path. Never use `/var/lib/intake/apply`: that is the owned Apply service's gate, which designation refuses. The runner refuses a gate made on the host under another user or path.

The command makes only identity reads, and checks the target, origin and gate, before it writes anything. It prints `designation_complete` or one `designation_refused` line with a code (and, for `designation_permission_missing`, the missing rulesets). It never prints a token or a token file path, and refuses a server that sends a token back (`designation_token_echoed`). A target is designated once. If the command stops after recording the deployment but before publishing `activation.json`, run it again with the same origin, label, writer and gate to finish (`activation_completed`); nothing writes until then. The activation appears whole or not at all. The runner refuses to dispatch if its write token belongs to any user other than the designated writer (`writer_identity_changed`).

### Manual smoke scripts

The shell scripts in `tests/` and `tests/dispatch/` are manual qualification. They need a paired VM, a disposable Linux engine or Docker Compose, so no CI job runs them. The sections above give the arguments of most of them. Three are described only here:

- `tests/fixture-smoke.sh` starts the release fixture from `tests/fixture.compose.yaml` under its own Compose project and checks it, independently of a developer's Compose project. It needs Docker Compose.
- `tests/journal-recovery.sh <runner image>` runs inside a qualification VM, with disposable containers and one fresh named volume.
- `tests/tool-worker-smoke.sh [host]` runs inside a network-disabled worker and checks that the egress proxy refuses public hosts when no turn policy is set. The host defaults to `inventory.invalid`.

`pnpm test:deployment:smoke` checks that every one of them parses, with the shell it declares. A script declares its shell in its shebang. A library that other scripts source, such as `dispatch/witness.sh`, has no shebang and declares its shell with a `# shellcheck shell=bash` (or `sh`) line; a file that declares neither fails the check. Bash scripts are parsed with `extglob` on; options in a shebang are not used. It needs no VM and does not run them. The Python policy tests in `tests/` run in CI through `pnpm test:deployment`.

### Qualification, restart and troubleshooting

On the Pi, finish image import and digest verification before starting agent sessions. Drain the dedicated VM before running the restart fixture. From this directory run `tests/guest-restart.sh` with the dedicated VM name, candidate runner image and compatible previous runner image. It changes the VM boot ID, reads the persisted terminal journal with both images and refuses repeated execution. The candidate also records a failed entry with its cause, which the previous image reads as the outcome alone and the candidate reads back with the cause. The host Compose project continues running during a guest reboot.

For concurrent cancellation qualification, build the runner Dockerfile's `controlled-lifecycle` target with the same app and tools image arguments as the personal target. Load it into the dedicated VM. Run `tests/dispatch/smoke.sh` with `INTAKE_TEST_VM_LIFECYCLE=controlled`, the VM name, controlled runner and host app image. The fixture opens two paired relays. One worker starts Chromium in its own guest container and deliberately outlives transport loss. The application cancels it, checks capability revocation and confirms its sibling is still running, then lets the sibling finish. This target uses synthetic sessions and requires no linked account.

#### Turn lifecycle scenarios

Container smoke runs mount `intake-server/tests` and `test-kit` read-only. The latter is mounted as `@invimport/test-kit` under the server's `node_modules`. The smoke and live tool scripts use the functional files in `intake-server/tests/agents/`, which keep relative fixture imports so older app images can load them.

Five more modes of `tests/dispatch/smoke.sh` check how turns are admitted, gated and cancelled on a real VM, and what a turn's raw output record keeps. Each mode runs from the checkout (not with a host app image), on the runner target it names, and refuses an image whose `bench.fixture-target` label differs. Build each target with the same app and tools image arguments as the personal target, load it into the VM, and run one mode at a time with `INTAKE_TEST_VM_LIFECYCLE=<mode>`, the VM name and the image:

| Mode | Runner target | What it shows | Deadline per step, whole mode |
| --- | --- | --- | --- |
| `capacity` | `controlled-lifecycle` | With the VM's turn capacity the lowest limit, an extra session stays queued with no slot claim committed at any point of its invocation (a trigger logs every claim); with the relay's lanes the lowest, it claims and is requeued with no command recorded. Each case's control lifts its limit and must see the case's first assertion fail. | 900 s, 2,400 s |
| `admission` | `controlled-provider` | A CLI that never answers `initialize` within the 45 s admission bound is requeued for each counted retry, then fails with `agent_admission_timeout`; one slow only once finishes on its retry; a second turn starts no guest while the first is held at its `initialize` reply, nor while it is admitted but holds its start report, and starts one only after that report reaches the coordinator and before the gate's own hold on the first turn would end. Each witness belongs to the second turn: its lane's `go`, seen by a pass-through in front of the coordinator, and the guest the relay's `guest_launch` line names for that lane. The bypass run (`startupHoldMs: 0`) must start one early. | 1,200 s, 1,800 s |
| `gate-cancel` | `controlled-provider` | A turn held at the startup gate behind a sibling held at its admission reply settles `cancelled` within 10 s of the cancellation request, with no lane started for it and no command recorded. The bypass run must start its lane and create that launch's guest. | 420 s, 900 s |
| `raw-output` | `controlled-provider` | A Claude subscription tool turn whose fake CLI prints every credential it can see, with two new tokens saved to the store while it is held, stores a record that keeps its text and none of the three tokens, with the guest-local capability redacted; a Codex subscription tool turn whose account file holds an opaque canary stores a withheld record (counts only). Each record crosses the tool worker, the guest and the coordinator to a stored row. | 600 s, 1,500 s |
| `greeting-cancel` | `controlled-greeting` | A turn cancelled while its guest's peer is held before greeting, with its peer, worker and egress each started and none exited (from the engine's event log, by container ID), has those three containers destroyed within 10 s of the cancellation request, well inside the 45 s peer wait. | 420 s, 600 s |

Each step runs under its deadline and a stall watchdog that ends it after `INTAKE_TEST_VM_STALL` seconds (150 by default) without output. Every step sets `INTAKE_TEST_VM_CONTROL` to `0` or `1` itself, and each case prints which assertion it ran (`smoke: assertion normal passed: <case>` or `control`). A step fails unless its log shows each case it names passed with the assertion it asked for, so a name pattern that selects nothing, a case skipped for the wrong mode or a control flag inherited from the shell cannot pass.

The whole mode runs as one process group under the mode deadline (`INTAKE_TEST_VM_MODE_DEADLINE` overrides it); every relay and step stays in that group, and a step past its own deadline is ended with its descendants. The group's ID is taken in a section where `HUP`, `INT` and `TERM` only mark the run as interrupted, so cleanup cannot start between the launch and the registration; the run exits on the signal once the ID is recorded. `INTAKE_TEST_VM_SIGNAL_PROBE` (`allocation`, `launch`, `step` or `cleanup`) sends the run `TERM` inside the named gap, to check this. Helpers' temporary files (pairing's staging directory, each test's directories) go under the run's state directory (`TMPDIR`), so they are removed with it even when a helper is killed first. Cleanup is installed before anything is allocated, runs on every exit, ignores further signals and works to one absolute deadline (`INTAKE_TEST_VM_CLEANUP`, 180 s by default) that covers every command in it, local removal included. Each command runs in its own process group with its output going to a file, and the group is killed when the command ends or the deadline passes: it stops the run's process group, removes this run's guest containers by the run IDs its relays launched, its pairing directory and its database container, then checks each is gone. A command reached after the deadline does not run and counts as unconfirmed. Anything left, or a check that cannot run, fails the run and prints the run's ID, its local directory (kept), pairing directory, database container and guest launches.

The modes use an isolated pairing directory under `/tmp/bench-pair-<id>` in the VM. Each controlled subscription scenario seeds an inert Claude default version there before the first launch. The `raw-output` scenario also seeds an inert Codex sign-in and rotates the Claude default while a turn holds its original version. No real account or token is read. The fake CLI reads its delays and holds from `fake-session.json` in its session directory, which the tests write before the turn starts.

Every mode of `smoke.sh`, the default and `controlled` modes included, starts nothing in the VM's other containers, such as the personal `bench-claude-*` and `bench-codex-*` services. The run first lists the VM's containers. If it holds any besides guests, status and catalogue forwarding is turned off (`INTAKE_VM_STATUS_FORWARDING=0`), so its relays carry turns only; a run that asks for forwarding (`INTAKE_VM_STATUS_FORWARDING=1`) is refused with a message naming the containers before anything is paired or started. The four scenario modes turn forwarding off whatever the VM holds. After the listing, every `limactl` call the run, its relays and its tests make passes a guard on `PATH` that refuses any `docker exec`, an argument that is exactly the name of a container the VM held before the run, or an argument that starts with the personal pairing directory, and the run fails if it refused anything. The guard reads whole arguments only: it does not look inside a `sh -c` script or inside an option such as `--volume=…`. Because it refuses every `docker exec`, a run whose relays forward provider status fails on any VM, including a dedicated one: the `controlled` mode on a VM with no other containers, and any run with `INTAKE_VM_STATUS_FORWARDING=1` ([#477](https://github.com/MitchReyno/InvenTree-Importer/issues/477)). Two kinds of call go to Lima directly, each with a fixed command: the inventory that feeds the guard (`docker ps -a --format '{{.Names}}'`, read-only; a run whose inventory fails stops) and cleanup's own calls, which list `bench-tool-` containers, remove only those named after this run's launches, remove this run's pairing directory and check both are gone.

The capacity cases need a VM whose turn capacity is exactly 3: the VM-capacity case needs it below 4 (the tests' session limit) and the relay-lanes case above 2 (its lanes). A 4 GiB VM reports 3. They don't show how much memory real provider turns use; `tests/measure-turn-memory.sh VM [interval] [samples] [deadline]` samples each turn container's `memory.peak` and `memory.current` and the VM's `MemAvailable` during any run, read-only. A sample that takes longer than its deadline (30 s by default) is stopped with everything it started, and the sampler exits 124.

- **Offline runner.** Check the selected Lima instance, host loopback coordinator port and matching pairing directories. Start one relay per provider route; it carries the route's simultaneous turns. A turn that finds every connection busy goes back to the queue. A turn whose route has no relay connected fails: a subscription turn without tools with `agent_login_required` (sign in), and any other turn with `agent_vm_unavailable`. A turn that did get a connection, on any route, a subscription one included, fails with `agent_vm_unavailable` if that connection closes before its command is sent: the relay was running, so check the VM and relay rather than the sign-in. A guest login failure needs a sign-in instead. A guest launcher still running 60 s after its connection closed (20 s while the relay stops) is stopped and the turn keeper is asked to stop its run, logged as `guest_teardown_overdue`; that request confirms nothing to the coordinator, so the coordinator keeps the turn's slot until the guest's removal receipt arrives.
- **Browser fails to start.** `browser-policy.sh` installs the packaged Chromium seccomp policy in the guest directory. The worker needs a writable temporary profile and enough PID and memory capacity.
- **A web request returns 403.** `X-Bench-Refusal` names the reason. Public pages are off unless the turn's sealed setting turns them on. A protected hostname that fails to resolve refuses public hosts for the rest of the turn; check `INTAKE_AGENT_PROTECTED_ORIGINS`.
- **Interrupted turn.** Preserve the lineage, attempt and journal. Restart the matching relay and inspect the retained attempt. Follow [Lost turn acknowledgement](#lost-turn-acknowledgement) for the probe deadline, removal checks and worker restart behavior.
- **Credential management unavailable.** Restore the management tunnel and check configuration status. Explicitly repeat a credential change only after checking its acknowledged revision. For ChatGPT, enable device-code sign-in in the operator's security settings and start a fresh challenge after an expired or denied one.

The qualification exercises two simultaneous controlled turns on each installation. The configured worker ceilings are 640 MiB for the tool worker, 256 MiB for its paired supervisor and 64 MiB for its provider tunnel. Chromium shares the worker's 128-task limit. VM memory and deployment load determine available headroom for real sessions. The physical qualification measurements and tested image identities are recorded on the deployment PR.

#### Guest bundle qualification

A change to the guest bundles, their build or the launch commands is qualified on a rebuilt runner with every row below. Each row selects its cases by name and fails if a selected case doesn't run.

- **Deadlines.** Each row runs under an outer deadline: 20 minutes for O1 and O2, 30 for L1–L3. O3 uses `smoke.sh`'s own step and mode deadlines.
- **A failed or timed-out row stops qualification on that VM.** Before going on, check by hand that any `pnpm vm:setup` or provider script the row started has finished (a provider script runs in its own process group and can outlive the row), that the row's relays have exited, and that `docker ps -a` in the VM shows no container the row started. The long-lived provider services `pnpm vm:setup` provisions (the Claude and Codex management, catalogue and egress containers) are exempt; after a failed L3, check that they run on the candidate image or rerun `pnpm vm:setup`. Remove any leftover by hand, record what was found on the PR, and rerun from that row. The offline rows run on a dedicated VM with no provider services.
- **Each row runs in its own environment.** Clear `INTAKE_VM_CLAUDE_SUBSCRIPTION`, `INTAKE_VM_CODEX_SUBSCRIPTION`, `INTAKE_VM_BUILTIN_TOOLS`, `INTAKE_TEST_VM_LIFECYCLE`, `INTAKE_VM_STATUS_FORWARDING`, `INTAKE_TEST_LIVE_CLAUDE` and `INTAKE_TEST_LIVE_CODEX` first, then set only what the row names (for example `env -u INTAKE_VM_CLAUDE_SUBSCRIPTION -u … <command>`).
- **Launches.** Besides its own pass condition, each row checks the commands that really ran, against an independent witness: Docker's own start events in the VM. `tests/dispatch/check-launches.cjs <relay log> <started log> <end marker>` does this. The started log is `docker events --since <start> --filter type=container --filter event=start --format '{{.Actor.Attributes.name}}'`, collected for the whole row by `tests/dispatch/witness.sh`. After the row's relays have stopped, the harness starts a throwaway container named as the end marker; the marker in the log shows the capture covered the whole row, and a log without it fails. The collector runs in the VM and is stopped there through the PID file it writes: stopping only the local `limactl` leaves it running in the VM, holding one of the VM's SSH sessions, and enough of those make Lima refuse new ones. Each record proves only what its writer launched, so every guest container Docker started must have its own `guest_launch` record. Its run and role come from the exact container name (`bench-turn-<run>` is a plain-route supervisor, `bench-tool-<run>` a worker, `-peer` a supervisor, `-egress` egress), and the record must match them, name that container with `--name`, and run that role's exact command after the image (`python3 /opt/guest-tools/guest-egress.py`, or `node --no-experimental-strip-types --enable-source-maps dist/guest/<entry>.mjs`), with no `NODE_OPTIONS`. `smoke.sh` (O1–O3) and `live-tools.sh` (L2) do all of this themselves. For L1, keep the relay's error output (`2> >(tee relay.log >&2)`), define `guest` as the harnesses do, source `witness.sh`, call `witness_start` before the relay, stop the relay, then call `witness_finish` and run the check; L3 inspects its running containers instead. A guest another checkout starts on the same VM fails the check too, as one checkout drives a VM at a time.

| Row | Image | Harness and settings | Pass condition | Expected launches |
| --- | --- | --- | --- | --- |
| O1 | `controlled-provider` | `tests/dispatch/smoke.sh "$vm" <runner>` | Its four completed journals | Bundle supervisor for every run |
| O2 | `controlled-lifecycle` | The same script with `INTAKE_TEST_VM_LIFECYCLE=controlled` and `INTAKE_VM_STATUS_FORWARDING=0` (the smoke guard refuses forwarding's `docker exec` calls, [#477](https://github.com/MitchReyno/InvenTree-Importer/issues/477)) | `shared-vm-cancellation.functional.test.ts`'s assertions | Bundle worker (the fixture) and supervisor; egress as before |
| O3 | Each mode's target (see [Turn lifecycle scenarios](#turn-lifecycle-scenarios)) | `smoke.sh` once per mode: `capacity` on the 4 GiB VM, then `admission`, `gate-cancel` and `greeting-cancel`. `capacity` records the capacity the warm-up greeting reported, and any value but 3 stops the row | Each mode's assertions; `greeting-cancel` must also show the fixture's `held` line | Bundle supervisor and worker: the production worker in `admission` and `gate-cancel`, the fixture in `capacity` and `greeting-cancel` |
| L1 | `personal` | The linked personal installation (its signed-in provider state, egress services and pairing). One plain relay per case with `INTAKE_VM_CLAUDE_SUBSCRIPTION=1` or `INTAKE_VM_CODEX_SUBSCRIPTION=1`, tools unset, and the test's pairing directory and port; an owned loopback PostgreSQL as `smoke.sh` starts it, with `INTAKE_TEST_ADMIN_URL` and `INTAKE_TEST_ALLOW_CREATE_DATABASE=owned-sandbox`. Then `shared-vm.functional.test.ts` with `--test-name-pattern='sealed personal-subscription session'` and `INTAKE_TEST_LIVE_CLAUDE=personal-subscription`, or `'sealed chatgpt-subscription session'` and `INTAKE_TEST_LIVE_CODEX=chatgpt-subscription` | The selected case passes; a skip fails the row | Bundle supervisor |
| L2 | `personal` | `tests/dispatch/live-tools.sh` four times, one at a time: Claude and Codex, each with web `off` and `on` | Its existing checks | Bundle worker and supervisor; egress as before |
| L3 | `personal`, through `pnpm dev` after `pnpm vm:setup` reprovisions the provider services | Inspect the running management and catalogue containers: each `.Image` must be the candidate image ID and its command the bundle command; launch lines are supporting evidence only. Restart the Codex management container, then poll `GET /api/v1/agents/provider-status?refresh=true` for up to 60 s and accept the first `signed_in`. With both providers on subscription authentication, take a baseline of each provider's subscription catalogue row (`refresh_seq`, `refresh_requested_at`, Claude `attempted_at`, Codex `read_at`), request a refresh, and poll until `refresh_seq` has advanced, the request is cleared and the result is newer than the baseline. | Claude `saved`, with a newer attempt that has `failure='not_listed'` and `attempt_in=vm`. Codex `signed_in`, with a non-empty list, `source=cli`, `read_in=vm`, a newer `read_at`, no failure, and `current` in `GET /api/v1/agents/models` | Bundle `credential` and `catalog` |

Also check the runner's default command after the build: `docker image inspect --format '{{json .Config.Cmd}}' "$runner_image"` must print `["node","--no-experimental-strip-types","--enable-source-maps","dist/guest/guest-main.mjs"]`.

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
