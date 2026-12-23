# Development VM for Processing

**Purpose** — Run provider sessions on a personal development machine with a shared guest.

**Include** — Provisioning, subscription sign-in, managed startup and manual relay operation.

**Exclude** — Use [portable deployment](../tooling/deployment/README.md) for production packaging and [local development](development.md) for application startup.

Start with the [local prerequisites](../README.md#requirements). Sessions share a trust domain. Use only authorised accounts and data. Real turns can incur charges.

Use this when a Processing session should run Claude or Codex inside the shared VM. `pnpm dev` runs the session coordinator from this checkout. The relay and the provider CLIs run in a Lima VM, from a private runner image. Subscription tokens are entered in the app.

You need Lima (`limactl`) and Docker on an Apple-silicon Mac. Then run:

```sh
pnpm vm:setup
```

It builds the app, guest and runner images, creates the VM `bench-agent` from `tooling/deployment/lima/agent.yaml`, loads the runner image, pairs the coordinator with the guest, installs the guest browser policy, sets up the guest's compressed swap and memory-pressure log, and starts both providers' guest services.
The first run takes several minutes. It is safe to run again: each step is skipped when its result is already in place, and it never replaces a pairing, a provider sign-in or the VM's disk.
A pairing found on one side only stops it with `vm_pairing_mismatch`, naming both places and changing neither. A VM it started is stopped at the end unless `INTAKE_VM_KEEP_RUNNING=true`.

The VM gets the template's 4 CPUs, 4 GiB of memory, which holds three agent turns at once, and a 20 GiB disk. Setup resizes an existing VM of another size while it is stopped, growing a smaller disk and keeping a larger one; a running one is left as it is, with a line saying to stop `pnpm dev`, run `limactl stop <vm>` and run setup again.
The [deployment guide](../tooling/deployment/README.md#sizing-the-agent-vm) has the sizing for other machines.

The pairing is in `vm-pair` in the development state directory (`~/.local/state/bench-intake` unless `INTAKE_DEV_STATE` says otherwise).
Another VM name, guest directory, runner image tag or port can be set with `INTAKE_VM_NAME`, `INTAKE_VM_GUEST_DIR`, `INTAKE_VM_RUNNER_IMAGE` and `INTAKE_VM_PORT`, the same settings `pnpm dev` reads.

Turn on real agents in the VM in `.env`, then restart `pnpm dev` so it reads the file:

```dotenv
INTAKE_USE_MOCK_AI_AGENTS=false
INTAKE_RUN_AGENTS_IN_VM=true
```

`pnpm dev` boots the VM and starts the relays, and stops them with the app (the VM only if that run booted it); see [running the agent VM with the app](#running-the-agent-vm-with-the-app).
Before the relays start it checks that the guest runner image matches the checkout, and rebuilds and reloads it, restarts the guest services and reinstalls the browser policy when they are out of date.
It removes runner images that a newer one has replaced, so the VM's disk doesn't fill up over refreshes.

Sign in once, with `pnpm dev` running: the dialogs reach the VM through the app and the relays. On the Claude card in **Settings › Agents**, choose **Subscription token…**, paste a token from `claude setup-token`, choose **Check token** and then **Use this token**.
The token stays out of `.env`. [Claude Code authentication](https://code.claude.com/docs/en/authentication#generate-a-long-lived-token) describes that command.
On the Codex card, choose **Sign in to ChatGPT…**, approve the code it shows, and choose **Use this sign-in**. Then choose **Save changes**: a checked token or sign-in takes effect only when the page is saved.
Enable device-code sign-in in [ChatGPT security settings](https://chatgpt.com/#settings/Security) first. Choose **Claude** or **Codex**, **Subscription**, and a model, then start a new Processing session.

VM sessions can search the web through their provider and, while **Settings › Agents › Web research › Allow public web pages** is on (the default), read public pages through each turn's egress proxy.
`INTAKE_VM_AGENT_TOOLS=false` selects `shared-vm-agent/1`, the same VM with one guest turn and no tools.

**An existing setup** made by hand from an earlier version of this section: run `pnpm vm:setup` once with the same `INTAKE_VM_*` settings.
It keeps your pairing and sign-ins, and replaces the guest services on the current runner image. A pairing directory elsewhere can stay where it is: set `INTAKE_VM_PAIR` to it.

**After updating the checkout**, run `pnpm vm:setup` again when the guest or keeper changed: it refreshes the runner and reinstalls the keeper.
Before updating from a version that ran scripted agents in the VM, let their turns finish. If one can't, [clear the batches](development.md#clearing-batches), which deletes every development batch with its history and photos: stop the app, and run it without `--write --yes` first to see what would go. Otherwise the worker refuses to start with `agent_reap_confirmation_required`, because no guest can answer for such a turn.

## Running the VM side yourself

Only with `INTAKE_VM_MANAGED=false` in `.env`. With management on, `pnpm dev` runs the relays itself. Prepare the VM with `pnpm vm:setup` as above. Set `vm` to the instance name (default `bench-agent`) and start it with `limactl start "$vm"` if stopped.
An unmanaged `pnpm dev` doesn't touch the VM: when the local runner image is older than the checkout it warns, and `pnpm vm:setup` refreshes it.

Start one relay per provider and authentication method, each in its own terminal. Each relay can carry several simultaneous turns. It retries until the coordinator is listening, so it can start before `pnpm dev`. Export the variables in that terminal first:

```sh
vm=bench-agent
export INTAKE_RUNNER_IMAGE=bench-intake-runner:personal
export INTAKE_VM_PORT=14313
guest_directory=$(limactl shell --workdir=/ "$vm" sh -c 'printf %s "$HOME/bench-intake-guest"')
```

```sh
INTAKE_VM_BUILTIN_TOOLS=1 INTAKE_VM_CLAUDE_SUBSCRIPTION=1 \
  node tooling/deployment/bridge/relay.mjs \
  "$vm" "$INTAKE_VM_PORT" "$guest_directory" "$INTAKE_RUNNER_IMAGE"
```

```sh
INTAKE_VM_BUILTIN_TOOLS=1 INTAKE_VM_CODEX_SUBSCRIPTION=1 \
  node tooling/deployment/bridge/relay.mjs \
  "$vm" "$INTAKE_VM_PORT" "$guest_directory" "$INTAKE_RUNNER_IMAGE"
```

For API keys, keep both subscription relays running for management and start the [key relays](../tooling/deployment/dispatch.md#shared-vm-sessions-with-native-tools) with the same arguments and separate route flags.

Use another free loopback port when `14313` is already taken, and use that same port in `.env` and in all relays. Each tool turn's egress proxy allows the provider's hosts and keeps public pages off unless the turn's sealed web setting turns them on.
Details and limits are in the [deployment guide](../tooling/deployment/dispatch.md#shared-vm-sessions-with-native-tools).

For `shared-vm-agent/1` (`INTAKE_VM_AGENT_TOOLS=false`), start each relay without `INTAKE_VM_BUILTIN_TOOLS=1`.

Signing in needs no forward: the Settings › Agents dialogs send their commands through the app and these relays.

## Running the agent VM with the app

With the two real-agent settings above enabled, `pnpm dev` manages the Lima instance and runs one relay per provider and authentication method by default.

| Setting                  | Default                                                             | What it names                                                                      |
| ------------------------ | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `INTAKE_VM_MANAGED`      | on for real VM agents                                               | Switch. `false` leaves the VM side to you; `true` with scripted agents is refused. |
| `INTAKE_VM_NAME`         | `bench-agent`                                                       | The Lima instance.                                                                 |
| `INTAKE_VM_PAIR`         | `vm-pair` in the development state directory                        | The host side of the pairing `pnpm vm:setup` makes.                                |
| `INTAKE_VM_PORT`         | `14313`                                                             | The loopback port the session worker listens on.                                   |
| `INTAKE_VM_GUEST_DIR`    | `bench-intake-guest` in the guest user's home, looked up after boot | The guest side of the pairing; an explicit value is an absolute path.              |
| `INTAKE_VM_RUNNER_IMAGE` | `bench-intake-runner:personal`                                      | The personal runner image loaded into the VM's Docker.                             |
| `INTAKE_VM_KEEP_RUNNING` | `false`                                                             | Switch. `true` leaves a VM this run booted running after the app stops.            |

Explicit values always win. The startup summary names the VM and lists each value it filled in, for example `Defaults used: INTAKE_VM_NAME=bench-agent, …`. A non-default Lima home is taken from `LIMA_HOME` in the shell that runs `pnpm dev`, not from the env file. Refreshing a VM is refused with `vm_relays_running` while a relay for that name runs in the same Lima home, or in one that can't be read from its process.

Before anything starts, `pnpm dev` checks that the pairing directory holds `ca.pem`, `cert.pem` and `key.pem`, and otherwise stops with `vm_pairing_missing`, telling you to run `pnpm vm:setup`.

After the database is ready, `pnpm dev` boots the VM if it is stopped (about 22 s on an M1) and looks up the default guest directory if needed. While the VM boots it builds the local images if they are older than the checkout. It then removes runner images nothing uses any more. When it booted the VM itself, it first removes turn containers that the VM's last stop left behind. Then it keeps the runner current, checking each part on its own so a refresh that failed part-way is finished on the next start:

- the guest runner image's source digest, a SHA-256 of every file the stages the runner is built from copy, and of the guest image's copied files, (`tooling/dev/runner-digest.cjs`), which each image carries as the label `org.bench-intake.source-digest`. The files are the ones each build context sends by its `.dockerignore`, so a file Git ignores but the build copies counts too. The runner is built on the app image's `runtime` stage, which has no UI, so a frontend edit leaves it current;
- each guest service container's image, mounts and running state;
- the installed browser policy, when VM tools are on;
- the guest memory setup, compared with `tooling/deployment/guest/memory.sh` (see [guest memory](../tooling/deployment/README.md#guest-memory)).

When anything is out of date it runs only the steps still needed: rebuild (only when the local image is stale too) and load the runner, reinstall the browser policy, reapply the guest memory setup, reprovision the services, or start a stopped one. Each build tags its app and guest images for itself and removes those tags once the runner is built, and the load carries the exact runner image that build made or the check found. Two checkouts building on one Docker engine therefore never package each other's sources. After a load, the image the services ran before is removed once they have moved off it. The output says when it refreshed and how much space it freed. A guest that runs out of disk during a load stops startup with `vm_disk_full`, saying how to make room. Any other failed rebuild or load stops startup with `vm_runner_image_refresh_failed`, and a service that won't start with `vm_guest_service_start_failed` naming it, all before any relay starts. With `INTAKE_VM_MANAGED=false` it only compares the local runner image and warns when it is stale.

Then it starts `vm-relay-claude`, `vm-relay-codex`, `vm-relay-claude-key` and `vm-relay-codex-key` using `INTAKE_VM_PORT`, with the tool worker unless `INTAKE_VM_AGENT_TOOLS=false`. Each carries as many turns at once as **Sessions at once** and the VM's memory allow (the relay's default capacity of 8 covers any setting). An idle relay starts no guest: it offers a lane to the coordinator and starts the guest's containers when a turn needs them. The launcher doesn't pass `INTAKE_VM_RELAY_TURNS`; lower **Sessions at once** to run fewer turns. A turn that finds them all busy goes back to the queue. Each tool turn may use up to about 1 GiB, so the coordinator runs no more turns than the VM holds (three in the 4 GiB development VM), and starts them one at a time; see [sizing the agent VM](../tooling/deployment/README.md#sizing-the-agent-vm).

They keep running through source reloads. If one of them exits, for example because the VM was stopped elsewhere, the app stops with `<name> stopped; stopping the app.` Lima's own messages are printed as `limactl` log lines, so a slow or failed boot shows its progress and cause.

When the app stops, it stops the app processes first and waits for them to exit, then the four relays, and then the VM, but only if this run booted it and `INTAKE_VM_KEEP_RUNNING` is not `true`. The relays outlast the agent worker because a stopping worker confirms each running VM turn was removed through a relay's next connection, waiting up to 30 s for it. A VM that was already running is left running, because something else may be using it. If the stop fails, the app says so, names the `limactl stop` command to run and exits with status 1.

From when the app begins stopping its processes until a VM this run booted has stopped, the next Ctrl-C is held with a message, and the one after quits at once. A VM stop already under way still finishes. Quitting before it starts, or killing the run outright, leaves the VM running; the next run then finds it running and leaves it running, so stop it with `limactl stop` when you are done.

The settings are checked before anything starts. `INTAKE_RUN_AGENTS_IN_VM=true` with scripted agents is refused (`scripted_vm_agents_unsupported`): they run only on the host. `INTAKE_VM_MANAGED=true` without `INTAKE_RUN_AGENTS_IN_VM=true` is refused (`vm_launch_requires_real_vm_agents`), as are values the relay would reject. When the default guest directory cannot be looked up after boot, startup stops with `vm_guest_dir_unavailable` before any relay starts.

Close any relay you started by hand before switching to this. With `INTAKE_VM_MANAGED=false`, start the relays yourself as described in the [deployment guide](../tooling/deployment/dispatch.md#app-to-guest-dispatch). `pnpm vm:setup` still prepares the VM, and signing in to the providers stays a one-off step.
