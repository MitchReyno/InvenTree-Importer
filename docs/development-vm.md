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

`pnpm dev` boots the VM and starts the relays, and stops them with the app (the VM only if that run booted it); see [running the agent VM with the app](../docs/development.md#running-the-agent-vm-with-the-app).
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

#### Running the VM side yourself

Only with `INTAKE_VM_MANAGED=false` in `.env`. With management on, `pnpm dev` runs the relays itself. Prepare the VM with `pnpm vm:setup` as above, and start it with `limactl start "$vm"`.
An unmanaged `pnpm dev` doesn't touch the VM: when the local runner image is older than the checkout it warns, and `pnpm vm:setup` refreshes it.

Start one relay per provider, each in its own terminal. A relay handles one turn at a time and keeps running. It retries until the coordinator is listening, so it can start before `pnpm dev`. Export the variables in that terminal first:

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

Use another free loopback port when `14313` is already taken, and use that same port in `.env` and in both relays. Each tool turn's egress proxy allows the provider's hosts and keeps public pages off unless the turn's sealed web setting turns them on.
Details and limits are in the [deployment guide](../tooling/deployment/README.md#shared-vm-sessions-with-native-tools).

For `shared-vm-agent/1` (`INTAKE_VM_AGENT_TOOLS=false`), start each relay without `INTAKE_VM_BUILTIN_TOOLS=1`.

Signing in needs no forward: the Settings › Agents dialogs send their commands through the app and these relays.
