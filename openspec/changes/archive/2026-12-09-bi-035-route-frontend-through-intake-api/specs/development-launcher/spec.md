# development-launcher delta

## MODIFIED Requirements

### Requirement: Launcher brings up the VM, tunnels and relays

When it manages the VM, the launcher SHALL, before the agent worker starts, boot the named Lima instance if it is not running (recording that this run booted it), and start one Claude and one Codex subscription relay on `INTAKE_VM_PORT`, with built-in tools exactly when `INTAKE_VM_AGENT_TOOLS` is true. It SHALL NOT forward ports 14315 or 14317, and SHALL NOT open an SSH tunnel for credential management. The development UI SHALL NOT proxy `/personal-runner/claude` or `/personal-runner/codex`.

#### Scenario: Stopped VM

- **GIVEN** the named VM is stopped
- **WHEN** `pnpm dev` starts with VM management
- **THEN** it boots the VM, then starts both relays, and the app reports ready

#### Scenario: Relays without tools

- **GIVEN** `INTAKE_VM_AGENT_TOOLS=false`
- **WHEN** the launcher starts the relays
- **THEN** each relay runs with its provider's subscription flag and without the built-in tools flag

#### Scenario: Credential paths are not proxied

- **GIVEN** `INTAKE_RUN_AGENTS_IN_VM=true` or the VM switch off
- **WHEN** the UI process starts
- **THEN** it does not proxy `/personal-runner/claude` or `/personal-runner/codex`

#### Scenario: VM fails to boot

- **GIVEN** the named instance does not exist or `limactl start` fails
- **WHEN** `pnpm dev` starts with VM management
- **THEN** startup fails with `vm_start_failed` and no application service is started

### Requirement: VM children outlive reloads and fail loudly

The relays SHALL survive source-code reloads of the application services. If a relay exits while the app is running, the launcher SHALL report it by name and stop the app.

#### Scenario: Source reload

- **GIVEN** the app is running with launcher-managed relays
- **WHEN** source code changes and the application services restart
- **THEN** the relays keep running and reconnect to the restarted session worker

#### Scenario: Relay dies

- **GIVEN** the app is running with launcher-managed relays
- **WHEN** a relay exits
- **THEN** the launcher writes that it stopped and stops the app

### Requirement: Launcher stops what it started

When the app stops for any reason after VM management began, the launcher SHALL first stop the application processes it owns and wait for them to exit, and only then stop the relays, so a stopping agent worker can still confirm its VM turns were reaped. It SHALL then stop the VM if, and only if, this run booted it and `INTAKE_VM_KEEP_RUNNING` is not true. A VM stop failure SHALL be reported with the command to retry and SHALL NOT prevent the rest of shutdown, including the supervisor lock release.

#### Scenario: VM booted by this run

- **GIVEN** `pnpm dev` booted the VM
- **WHEN** the developer presses Ctrl-C
- **THEN** the app stops, then the relays stop, then the VM stops

#### Scenario: VM already running

- **GIVEN** the VM was running before `pnpm dev` started
- **WHEN** the app stops
- **THEN** the relays stop after the app and the VM keeps running

#### Scenario: Relays outlive the stopping worker

- **GIVEN** a running VM tool turn
- **WHEN** the developer presses Ctrl-C
- **THEN** the relays are still running while the agent worker waits for the turn's removal proof, and are stopped once the worker has exited

#### Scenario: Keep running

- **GIVEN** `pnpm dev` booted the VM and `INTAKE_VM_KEEP_RUNNING=true`
- **WHEN** the app stops
- **THEN** the VM keeps running

#### Scenario: Startup fails after booting the VM

- **GIVEN** `pnpm dev` booted the VM and a later startup step fails
- **WHEN** the launcher exits
- **THEN** it stops the VM it booted

### Requirement: VM management is on by default for real VM agents

The launcher SHALL boot and stop the VM and its relays whenever real agents run in the VM, unless `INTAKE_VM_MANAGED` is false. `INTAKE_VM_MANAGED=true` with scripted agents or without agents in the VM SHALL be refused with `vm_launch_requires_real_vm_agents`. With management off, the launcher SHALL start nothing on the VM side, as before.

#### Scenario: Default on

- **GIVEN** real agents in the VM and no `INTAKE_VM_MANAGED`
- **WHEN** `pnpm dev` starts
- **THEN** it boots the VM if needed and starts both relays

#### Scenario: Opted out

- **GIVEN** real agents in the VM and `INTAKE_VM_MANAGED=false`
- **WHEN** `pnpm dev` starts
- **THEN** it starts no VM or relay, and relays the developer runs keep working

#### Scenario: Scripted agents in the VM

- **GIVEN** scripted agents with `INTAKE_RUN_AGENTS_IN_VM=true` and no `INTAKE_VM_MANAGED`
- **WHEN** `pnpm dev` starts
- **THEN** it starts nothing on the VM side, as before

#### Scenario: Management asked for without real VM agents

- **GIVEN** `INTAKE_VM_MANAGED=true` with scripted agents
- **WHEN** `pnpm dev` resolves its settings
- **THEN** it refuses with `vm_launch_requires_real_vm_agents` before any setup

### Requirement: One-command VM setup

`pnpm vm:setup` SHALL prepare everything VM agents need, using the same VM settings and defaults as `pnpm dev`. It builds the app, guest and runner images, creates or starts the named Lima instance from the repository's template, loads the runner image, pairs, and provisions both providers' guest services. It SHALL NOT create an operator key. It SHALL end by printing the remaining steps.

#### Scenario: Fresh clone

- **GIVEN** Lima and Docker installed, no VM, no pairing and no runner image
- **WHEN** the developer runs `pnpm vm:setup`, then sets `INTAKE_USE_MOCK_AI_AGENTS=false` and `INTAKE_RUN_AGENTS_IN_VM=true`, and runs `pnpm dev`
- **THEN** the VM exists, is paired and provisioned with the current runner image, `pnpm dev` starts without `vm_pairing_missing`, and the only remaining step is signing in

#### Scenario: Tailnet origin

- **GIVEN** guest services already provisioned, and `INTAKE_DEV_TAILSCALE` now on
- **WHEN** the developer runs `pnpm vm:setup`
- **THEN** the guest services are not replaced merely because the browser origin changed, and the pairing, store and sign-in directories are kept

### Requirement: VM setup is safe to rerun

`pnpm vm:setup` SHALL skip each step whose result is already in place. It SHALL NOT replace an existing pairing, provider sign-in or VM disk, and SHALL NOT create, delete or overwrite an operator key file. A pairing present on only one side SHALL stop the run with `vm_pairing_mismatch`, naming both directories and removing neither.

#### Scenario: Rerun on a working setup

- **GIVEN** a VM that `pnpm vm:setup` already prepared, with a saved Claude token and a ChatGPT sign-in
- **WHEN** the developer runs `pnpm vm:setup` again
- **THEN** it reports each step as already done, and the pairing and both sign-ins are unchanged

#### Scenario: Operator key on one side only

- **GIVEN** a host or guest operator key file, whether or not the two sides match, including a key present on only one side
- **WHEN** `pnpm vm:setup` runs
- **THEN** it does not stop for the key, and it leaves every existing key file in place

#### Scenario: Guest service stopped

- **GIVEN** a prepared VM whose Claude credential container is stopped
- **WHEN** the developer runs `pnpm vm:setup`, or `pnpm dev` starts with VM management
- **THEN** the container is started and confirmed running before setup reports done or the relays start, and a failed start stops the run naming that service

#### Scenario: Pairing only half present

- **GIVEN** a host pairing directory whose guest side is missing, or the reverse
- **WHEN** `pnpm vm:setup` reaches pairing
- **THEN** it stops with `vm_pairing_mismatch`, naming both directories, and removes neither

### Requirement: The runner image is kept current

Each runner image SHALL carry a digest of the source inputs of the build stages it was built from; files only other stages copy SHALL NOT change it. The runner SHALL be built on an app image stage without the UI. When the launcher manages the VM, it SHALL check before starting the relays that the guest image digest matches the checkout, that each guest service runs that image, and that the browser policy matches the checkout. A missing or stale guest image SHALL be rebuilt and loaded, and the guest services that run from it restarted, with the startup output saying so. A stale local image SHALL be built while the VM boots.

Before the relays start, the launcher SHALL remove the runner images no container uses. When this run booted the VM, it SHALL first remove stopped turn containers created before that boot, never one that is running or was created since; on a VM that was already running it SHALL leave turn containers alone, since another relay may own them. After moving the services to the current image, whichever run loaded it, it SHALL remove the image they ran before. It SHALL remove only images labelled as runner images and never one a container uses. A failed removal SHALL be reported and SHALL NOT stop startup. `pnpm vm:setup` SHALL remove unused runner images the same way, but SHALL NOT remove turn containers.

#### Scenario: Guest code changed

- **GIVEN** a managed VM whose runner image was built before a change to `intake-server/src/agents/shared-vm/`
- **WHEN** `pnpm dev` starts
- **THEN** it rebuilds and reloads the runner image, restarts the guest services, then starts the relays, and the summary says the image was refreshed

#### Scenario: Only the UI changed

- **GIVEN** a managed VM whose runner image matches the checkout except for a change under `frontend/src/`
- **WHEN** `pnpm dev` starts
- **THEN** it doesn't build or load the runner image

#### Scenario: Refresh failed part-way

- **GIVEN** a previous start loaded the current runner image but failed while reprovisioning the guest services
- **WHEN** `pnpm dev` starts again
- **THEN** it sees the services still on the old image and reprovisions them before starting the relays, without rebuilding

#### Scenario: Image current

- **GIVEN** a local and a guest runner image whose digests match the checkout
- **WHEN** `pnpm dev` starts
- **THEN** it doesn't build or load anything

#### Scenario: Replaced image removed

- **GIVEN** a stale guest runner image that the guest services run
- **WHEN** `pnpm dev` loads the new image and reprovisions the services
- **THEN** the image the services ran before is removed, and the output says how much space was freed

#### Scenario: Turn containers left by a stopped VM

- **GIVEN** a stopped VM with exited `bench-tool-*` containers that hold an older runner image
- **WHEN** `pnpm dev` boots it with VM management
- **THEN** the exited containers and the image only they held are removed before the relays start

#### Scenario: VM already running

- **GIVEN** a running VM with exited `bench-tool-*` containers
- **WHEN** `pnpm dev` starts with VM management
- **THEN** the turn containers and the images they hold are kept

### Requirement: A failed image refresh stops startup

If the rebuild or load fails, startup SHALL fail before any relay starts, and shutdown SHALL follow the existing stop rules. A load that fails because the guest ran out of disk SHALL fail with `vm_disk_full`, naming the VM and how to free space or grow its disk; any other failed rebuild or load SHALL fail with `vm_runner_image_refresh_failed`. A missing or mismatched operator key SHALL NOT stop the refresh. With VM management off, a stale image SHALL produce a warning naming `pnpm vm:setup`, and nothing is rebuilt.

#### Scenario: Rebuild fails

- **GIVEN** a stale runner image and a failing build
- **WHEN** `pnpm dev` starts with VM management
- **THEN** startup fails with `vm_runner_image_refresh_failed`, no relay starts, and the VM is stopped only if this run booted it and `INTAKE_VM_KEEP_RUNNING` is not true

#### Scenario: Guest disk full

- **GIVEN** a stale runner image and a guest whose disk fills during the load
- **WHEN** `pnpm dev` starts with VM management, or `pnpm vm:setup` runs
- **THEN** it fails with `vm_disk_full` naming the VM and how to make room, and no guest service is reprovisioned

#### Scenario: Refresh with a missing or mismatched operator key

- **GIVEN** a stale runner image, and no operator key file, or host and guest key files that differ
- **WHEN** `pnpm dev` starts with VM management
- **THEN** the refresh continues, neither key file is changed, and startup does not fail with `vm_operator_key_mismatch`

#### Scenario: Unmanaged VM with a stale image

- **GIVEN** `INTAKE_VM_MANAGED=false` and a stale runner image
- **WHEN** `pnpm dev` starts
- **THEN** it warns that the image is stale, names `pnpm vm:setup`, and starts as before

### Requirement: Switch values and retired names

Each switch SHALL accept `true`, `false`, `1` or `0` in any letter case, and treat an empty value as unset. The launcher and `pnpm codex:login` SHALL refuse the retired names `INTAKE_TARGET_PROFILE`, `INTAKE_PROCESSING_PROFILE`, `INTAKE_READ_ORIGIN`, `INTAKE_DEV_API_KEY` and `INTAKE_PERSONAL_MANAGEMENT`. Each name that has a replacement SHALL be reported with it. `INTAKE_PERSONAL_MANAGEMENT` SHALL be reported as unused, and SHALL NOT be reported as replaced by `INTAKE_RUN_AGENTS_IN_VM`.

#### Scenario: Invalid switch value

- **GIVEN** a switch set to a value such as `yes`
- **WHEN** the launcher reads its settings
- **THEN** it refuses with `invalid_development_setting` and names the variable without echoing its value.

#### Scenario: Retired name

- **GIVEN** an env file or shell setting containing `INTAKE_PROCESSING_PROFILE` or another retired name
- **WHEN** `pnpm dev` or `pnpm codex:login` starts
- **THEN** it refuses with `retired_development_setting`, names each retired variable, gives the replacement where one exists, names `INTAKE_PERSONAL_MANAGEMENT` as unused, and echoes no values.
