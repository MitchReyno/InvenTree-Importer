# development-launcher Specification

## Purpose

`pnpm dev` turns a small set of independently named switches into the processing profile, inventory target and optional services of the local app, so a developer can tell from the setting names alone what the app will run, and retired profile names fail with a pointer to their replacements.

## Requirements

### Requirement: Processing switches select the profile

The development launcher SHALL select the processing profile from `INTAKE_USE_MOCK_AI_AGENTS` (default true) and `INTAKE_RUN_AGENTS_IN_VM` (default false), and SHALL pass to the API and worker children only the resulting existing profile ID and the synthetic route `local`. Every profile it can select runs agent sessions and seals `bench-intake-input/7` stage inputs, and the session worker is the only processing worker it starts. Scripted agents run only on the host: mock agents with agents in the VM SHALL be refused with `scripted_vm_agents_unsupported`, and an `INTAKE_SYNTHETIC_ROUTE` other than `local` with `synthetic_route_mismatch`, before any setup, by every command that resolves these settings (`pnpm dev`, `pnpm codex:login` and `pnpm dev:wipe-batches`).

#### Scenario: Profile table

- **GIVEN** each combination below, with other switches at their defaults
- **WHEN** the launcher resolves the profile
- **THEN** it selects:

| Mock agents | VM    | Profile                                    |
| ----------- | ----- | ------------------------------------------ |
| true        | false | `synthetic-session/1` on the host          |
| true        | true  | Refused (`scripted_vm_agents_unsupported`) |
| false       | false | `native-agent/3`                           |
| false       | true  | `shared-vm-agent/4`                        |

#### Scenario: Defaults

- **GIVEN** no processing switches
- **WHEN** `pnpm dev` starts
- **THEN** the profile is `synthetic-session/1` on the host, and the startup output names it.

#### Scenario: VM pairing required

- **GIVEN** `INTAKE_USE_MOCK_AI_AGENTS=false` and `INTAKE_RUN_AGENTS_IN_VM=true` with an explicit `INTAKE_VM_PORT` that is not a port from 1 to 65535
- **WHEN** the launcher resolves the profile
- **THEN** it refuses with `invalid_vm_launch_setting` before any setup, naming `INTAKE_VM_PORT`.

#### Scenario: VM pairing defaults

- **GIVEN** `INTAKE_USE_MOCK_AI_AGENTS=false` and `INTAKE_RUN_AGENTS_IN_VM=true` without `INTAKE_VM_PAIR` and `INTAKE_VM_PORT`
- **WHEN** the launcher resolves the profile
- **THEN** it uses the default pairing directory and port 14313 instead of refusing.

#### Scenario: VM credential management

- **GIVEN** real agents in the VM (`INTAKE_USE_MOCK_AI_AGENTS=false`, `INTAKE_RUN_AGENTS_IN_VM=true`) or the VM switch off
- **WHEN** the UI process starts
- **THEN** it proxies no `/personal-runner` path; credential changes go through the intake API.

#### Scenario: Children share the route

- **GIVEN** the default switches
- **WHEN** `pnpm dev` starts
- **THEN** the API and session worker children both receive `synthetic-session/1` and the `local` route through their environment allowlists.

#### Scenario: Unsupported combination

- **GIVEN** each combination of mock agents and VM
- **WHEN** `pnpm dev` validates the settings
- **THEN** mock agents with VM on is refused with `scripted_vm_agents_unsupported`, naming `INTAKE_USE_MOCK_AI_AGENTS` and `INTAKE_RUN_AGENTS_IN_VM` and starting nothing, and each other combination maps to a profile in the table.

#### Scenario: Bridge route requested

- **GIVEN** `INTAKE_SYNTHETIC_ROUTE=bridge` in an env file or the shell
- **WHEN** `pnpm dev` resolves its settings
- **THEN** it refuses with `synthetic_route_mismatch`, naming the variable with the hint to use `local`, and starts nothing.

#### Scenario: Drain then switch

- **GIVEN** VM tool sessions, with `INTAKE_VM_AGENT_DRAIN` set to any non-empty value
- **WHEN** `pnpm dev` starts
- **THEN** it refuses with `retired_development_setting` and starts nothing.

#### Scenario: Switch before the drain completes

- **GIVEN** mock agents off and VM on
- **WHEN** `pnpm dev` starts
- **THEN** the children receive `shared-vm-agent/4`, and no start step sets, reads or waits on a drain.

### Requirement: Switch values and retired names

Each switch SHALL accept `true`, `false`, `1` or `0` in any letter case, and treat an empty value as unset. The launcher and `pnpm codex:login` SHALL refuse the retired names `INTAKE_TARGET_PROFILE`, `INTAKE_PROCESSING_PROFILE`, `INTAKE_READ_ORIGIN`, `INTAKE_DEV_API_KEY`, `INTAKE_PERSONAL_MANAGEMENT`, `INTAKE_USE_AGENT_SESSIONS`, `INTAKE_VM_AGENT_DRAIN` and `INTAKE_VM_AGENT_TOOLS`. Each name that has a replacement SHALL be reported with it. `INTAKE_PERSONAL_MANAGEMENT`, `INTAKE_USE_AGENT_SESSIONS`, `INTAKE_VM_AGENT_DRAIN` and `INTAKE_VM_AGENT_TOOLS` SHALL be reported as unused, and `INTAKE_PERSONAL_MANAGEMENT` SHALL NOT be reported as replaced by `INTAKE_RUN_AGENTS_IN_VM`. The replacement reported for `INTAKE_PROCESSING_PROFILE` SHALL name only switches that still exist.

#### Scenario: Invalid switch value

- **GIVEN** a switch set to a value such as `yes`
- **WHEN** the launcher reads its settings
- **THEN** it refuses with `invalid_development_setting` and names the variable without echoing its value.

#### Scenario: Retired name

- **GIVEN** an env file or shell setting containing `INTAKE_PROCESSING_PROFILE` or another retired name
- **WHEN** `pnpm dev` or `pnpm codex:login` starts
- **THEN** it refuses with `retired_development_setting`, names each retired variable, gives the replacement where one exists, names `INTAKE_PERSONAL_MANAGEMENT` as unused, and echoes no values.

#### Scenario: Sessions switch left in an env file

- **GIVEN** an env file that still sets `INTAKE_USE_AGENT_SESSIONS=false` or `INTAKE_VM_AGENT_DRAIN=true`
- **WHEN** `pnpm dev` starts
- **THEN** it refuses with `retired_development_setting`, names the variable as unused, and starts nothing, so the setting is never silently ignored.

#### Scenario: VM tools switch left in an env file

- **GIVEN** an env file that sets `INTAKE_VM_AGENT_TOOLS` to `true` or `false`
- **WHEN** `pnpm dev`, `pnpm vm:setup` or `pnpm codex:login` starts
- **THEN** it refuses with `retired_development_setting`, names `INTAKE_VM_AGENT_TOOLS` as unused, echoes no value and starts nothing.

### Requirement: VM launch settings are validated

The launcher SHALL accept an instance name matching `^[a-z0-9][a-z0-9-]*$`, an absolute guest directory matching `^/[a-zA-Z0-9_./-]+$`, an image reference matching `^[a-zA-Z0-9][a-zA-Z0-9._/:@-]+$` and an `INTAKE_VM_PORT` from 1 to 65535, the forms the relay accepts, whether each value is explicit or a default. It SHALL accept `INTAKE_VM_KEEP_RUNNING` and `INTAKE_VM_MANAGED` only as true, false, 1 or 0, whether or not the VM is managed.

#### Scenario: Missing or malformed VM setting

- **GIVEN** `INTAKE_VM_RUNNER_IMAGE` contains a space, or `INTAKE_VM_GUEST_DIR` is relative, or a VM setting is missing
- **WHEN** `pnpm dev` resolves its settings
- **THEN** a malformed value is refused with `invalid_vm_launch_setting`, naming that setting without its value, and a missing one takes its default

#### Scenario: Invalid keep-running switch

- **GIVEN** `INTAKE_VM_KEEP_RUNNING=yes`
- **WHEN** `pnpm dev` resolves its settings
- **THEN** it refuses with `invalid_development_setting`, naming `INTAKE_VM_KEEP_RUNNING`

#### Scenario: Invalid managed switch

- **GIVEN** `INTAKE_VM_MANAGED=maybe`
- **WHEN** `pnpm dev` resolves its settings
- **THEN** it refuses with `invalid_development_setting`, naming `INTAKE_VM_MANAGED`

### Requirement: Launcher brings up the VM, tunnels and relays

When it manages the VM, the launcher SHALL, before the agent worker starts, boot the named Lima instance if it is not running (recording that this run booted it), and start four relays on `INTAKE_VM_PORT`, one per provider route: Claude subscription (`INTAKE_VM_CLAUDE_SUBSCRIPTION=1`), Codex subscription (`INTAKE_VM_CODEX_SUBSCRIPTION=1`), Claude API key and Codex API key (`INTAKE_VM_API_KEY_PROVIDER=claude` or `codex`). Each relay SHALL carry only its own route's flag and SHALL run with built-in tools (`INTAKE_VM_BUILTIN_TOOLS=1`). It SHALL NOT forward ports 14315 or 14317, and SHALL NOT open an SSH tunnel for credential management. The development UI SHALL NOT proxy `/personal-runner/claude` or `/personal-runner/codex`.

#### Scenario: Stopped VM

- **GIVEN** the named VM is stopped
- **WHEN** `pnpm dev` starts with VM management
- **THEN** it boots the VM, then starts the four relays, and the app reports ready

#### Scenario: Relays always carry tools

- **GIVEN** real agents in the VM with VM management on, under any setting
- **WHEN** the launcher starts the relays
- **THEN** each of the four relays runs with its own route's flag (a subscription flag or `INTAKE_VM_API_KEY_PROVIDER`, never both) and the built-in tools flag, and none runs without tools

#### Scenario: Credential paths are not proxied

- **GIVEN** real agents in the VM (`INTAKE_USE_MOCK_AI_AGENTS=false`, `INTAKE_RUN_AGENTS_IN_VM=true`) or the VM switch off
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

### Requirement: VM settings have defaults

With agents in the VM, the development launcher SHALL default `INTAKE_VM_PORT` to 14313, `INTAKE_VM_PAIR` to `vm-pair` in the development state directory, `INTAKE_VM_NAME` to `bench-agent`, `INTAKE_VM_GUEST_DIR` to `bench-intake-guest` in the guest user's home directory, and `INTAKE_VM_RUNNER_IMAGE` to `bench-intake-runner:personal`. An explicit value SHALL always win. The startup summary SHALL mark each value it filled in as a default.

#### Scenario: Nothing but the switches

- **GIVEN** `INTAKE_USE_MOCK_AI_AGENTS=false` and `INTAKE_RUN_AGENTS_IN_VM=true`, no other VM setting, and a paired VM at the defaults
- **WHEN** `pnpm dev` starts
- **THEN** it uses port 14313, the default pairing directory, the instance `bench-agent`, the guest's `bench-intake-guest` directory and the image `bench-intake-runner:personal`, and the summary marks them as defaults

#### Scenario: Explicit values win

- **GIVEN** real agents in the VM (`INTAKE_USE_MOCK_AI_AGENTS=false`, `INTAKE_RUN_AGENTS_IN_VM=true`) with `INTAKE_VM_NAME=bench-agent-m1-local` and an explicit `INTAKE_VM_PAIR`
- **WHEN** `pnpm dev` starts
- **THEN** it uses those values, and the summary does not mark them as defaults

#### Scenario: The worker gets the resolved pairing

- **GIVEN** real agents in the VM, managed or not, with `INTAKE_VM_PAIR` and `INTAKE_VM_PORT` unset
- **WHEN** the agent worker starts
- **THEN** its environment carries the default pairing directory and port 14313

#### Scenario: Pairing follows the state directory

- **GIVEN** real agents in the VM, `INTAKE_DEV_STATE` naming another private directory and `INTAKE_VM_PAIR` unset
- **WHEN** the launcher resolves the pairing directory
- **THEN** it uses `vm-pair` inside that directory

### Requirement: VM management is on by default for real VM agents

The launcher SHALL boot and stop the VM and its relays whenever real agents run in the VM, unless `INTAKE_VM_MANAGED` is false. `INTAKE_VM_MANAGED=true` with scripted agents on the host or without agents in the VM SHALL be refused with `vm_launch_requires_real_vm_agents`; scripted agents in the VM are refused before this check (`scripted_vm_agents_unsupported`). With management off, the launcher SHALL start nothing on the VM side, as before.

#### Scenario: Default on

- **GIVEN** real agents in the VM and no `INTAKE_VM_MANAGED`
- **WHEN** `pnpm dev` starts
- **THEN** it boots the VM if needed and starts its four relays

#### Scenario: Opted out

- **GIVEN** real agents in the VM and `INTAKE_VM_MANAGED=false`
- **WHEN** `pnpm dev` starts
- **THEN** it starts no VM or relay, and relays the developer runs keep working

#### Scenario: Scripted agents in the VM

- **GIVEN** scripted agents with `INTAKE_RUN_AGENTS_IN_VM=true` and no `INTAKE_VM_MANAGED`
- **WHEN** `pnpm dev` starts
- **THEN** it refuses with `scripted_vm_agents_unsupported` and starts nothing

#### Scenario: Management asked for without real VM agents

- **GIVEN** `INTAKE_VM_MANAGED=true` with scripted agents and the VM switch off
- **WHEN** `pnpm dev` resolves its settings
- **THEN** it refuses with `vm_launch_requires_real_vm_agents` before any setup

### Requirement: The default guest directory is found inside the guest

When `INTAKE_VM_GUEST_DIR` is unset and the launcher manages the VM, it SHALL, after the VM is running and before starting the relays, use `bench-intake-guest` in the guest user's home directory, validated as an absolute guest directory. If the lookup fails or returns an unusable path, it SHALL fail startup with `vm_guest_dir_unavailable` before starting any relay, and shutdown SHALL stop the VM only if this run booted it and `INTAKE_VM_KEEP_RUNNING` is not true.

#### Scenario: Default resolved

- **GIVEN** a managed VM, no `INTAKE_VM_GUEST_DIR`, and a guest whose home directory is `/home/dev.guest`
- **WHEN** `pnpm dev` starts
- **THEN** the relays run with `/home/dev.guest/bench-intake-guest`

#### Scenario: Lookup fails after this run booted the VM

- **GIVEN** a managed VM this run booted, no `INTAKE_VM_GUEST_DIR`, and a home-directory lookup that fails or returns a relative or malformed path
- **WHEN** `pnpm dev` starts
- **THEN** startup fails with `vm_guest_dir_unavailable`, no relay starts, and the VM is stopped unless `INTAKE_VM_KEEP_RUNNING=true`

#### Scenario: Lookup fails on a VM that was already running

- **GIVEN** a managed VM that was already running and a failing home-directory lookup
- **WHEN** `pnpm dev` starts
- **THEN** startup fails with `vm_guest_dir_unavailable` and the VM keeps running

### Requirement: A missing pairing is refused before the VM starts

When the launcher manages the VM, it SHALL check before booting that the pairing directory holds `ca.pem`, `cert.pem` and `key.pem`, and SHALL otherwise refuse with `vm_pairing_missing`, naming `INTAKE_VM_PAIR` and telling the developer to run `pnpm vm:setup`, without booting the VM.

#### Scenario: Fresh clone without pairing

- **GIVEN** real agents in the VM, the default pairing directory, and no pairing made yet
- **WHEN** `pnpm dev` starts
- **THEN** it refuses with `vm_pairing_missing`, says to run `pnpm vm:setup`, and doesn't boot the VM or start any service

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

### Requirement: VM setup checks prerequisites and stops on failure

`pnpm vm:setup` SHALL check for `limactl` and `docker` before changing anything, and refuse with `vm_setup_prerequisite_missing` naming the missing tool. A failed step SHALL stop the run, naming the step. A VM this run started SHALL be stopped at the end unless `INTAKE_VM_KEEP_RUNNING` is true.

#### Scenario: Lima missing

- **GIVEN** `limactl` is not on `PATH`
- **WHEN** the developer runs `pnpm vm:setup`
- **THEN** it refuses with `vm_setup_prerequisite_missing` naming `limactl`, before building or changing anything

#### Scenario: A step fails

- **GIVEN** the guest services fail to provision
- **WHEN** `pnpm vm:setup` runs
- **THEN** it stops naming that step, runs no later step, and stops the VM if this run started it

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

### Requirement: A runner build and load stay exact

Each build SHALL tag the images the runner is built from with tags no other build uses, and SHALL remove them once the runner is built. The guest SHALL receive the exact runner image the run built or found current, even if the runner tag has moved since. A run SHALL hold the image under a tag of its own until the load is done. No build, pin or transfer tag SHALL remain on either engine after the load.

#### Scenario: Two checkouts build at once

- **GIVEN** two checkouts with different sources building the runner on one Docker engine at the same time
- **WHEN** each loads its runner into its VM
- **THEN** each guest runs the runner built from its own checkout's sources, labelled with that checkout's digest

#### Scenario: Runner tag moved before the load

- **GIVEN** a run that has built or checked its runner image
- **WHEN** another build moves the runner tag before the load
- **THEN** the guest receives the image the run built or checked, under the runner tag

### Requirement: The runner digest covers what the build contexts send

The runner's source digest SHALL cover the files each build context in its chain sends under the paths its stages copy, whether or not Git ignores them. The context's ignore file SHALL be the one BuildKit uses: the Dockerfile's own, else the context root's. Links, permission bits and directories SHALL count as COPY reproduces them, and files hard-linked together SHALL count as linked. Extended attributes are not covered.

#### Scenario: A Git-ignored file the build copies

- **GIVEN** a file that Git ignores but the app build context sends and a runner stage copies
- **WHEN** only that file changes
- **THEN** the digest changes, and `pnpm dev` refreshes the runner

#### Scenario: A file the build context leaves out

- **GIVEN** a file under a copied path that the context's `.dockerignore` excludes, such as a `__pycache__` file
- **WHEN** it changes
- **THEN** the digest is unchanged

### Requirement: Runner inputs the digest can't reproduce are refused

The runner's source digest SHALL refuse an input whose effect on the build it can't reproduce, rather than leave it out: a COPY source whose path goes through a link, a Dockerfile or ignore file that is a link or not a regular file, a wildcard, variable, quoted or escaped COPY source, a RUN mount, a heredoc, an ONBUILD trigger, a FROM expression it cannot resolve, an escape character other than `\`, and an ignore pattern with an escaped letter or digit.

#### Scenario: A Dockerfile that is a link

- **GIVEN** a runner Dockerfile that is a symbolic link
- **WHEN** the digest is computed
- **THEN** it fails with `runner_digest_unsupported_link` rather than hashing the link

### Requirement: Live app settings are named and complete

The launcher SHALL write to an external InvenTree only when `INTAKE_INVENTREE_READ_ONLY` is `false`, `INTAKE_INVENTREE_WRITE_ORIGIN` equals `INTAKE_INVENTREE_URL` exactly, `INTAKE_INVENTREE_WRITER_TOKEN_FILE` names a private file outside the repository, sign-in with InvenTree is on and agents are real. Otherwise it SHALL refuse before starting any service or touching any state, naming each setting but no value.

#### Scenario: Only the address changed

- **GIVEN** live settings for one server
- **WHEN** only `INTAKE_INVENTREE_URL` is changed to another server and the launcher starts
- **THEN** it refuses, naming `INTAKE_INVENTREE_WRITE_ORIGIN`, and nothing has started.

#### Scenario: Scripted agents

- **GIVEN** live settings with scripted agents
- **WHEN** the launcher starts
- **THEN** it refuses, naming `INTAKE_USE_MOCK_AI_AGENTS`.

### Requirement: Live app runs only code on main

The live app and its designation command SHALL refuse unless the source of the app, its packages and its tooling has no uncommitted or untracked files, and the commit is on `origin/main` as last fetched. A change to any of that source after the check SHALL stop the app as an operator's stop does. It MUST NOT restart the app or apply a migration.

#### Scenario: Unmerged branch

- **GIVEN** a clean checkout of a commit that isn't on `origin/main`
- **WHEN** the live app starts
- **THEN** it refuses before touching the live database, and says which commit it found.

#### Scenario: Frontend edited while running

- **GIVEN** a running live app with an idle runner
- **WHEN** a frontend source file changes
- **THEN** the app stops, says why, and doesn't start again by itself.

#### Scenario: Source edited during startup

- **GIVEN** a live app that passed the code check and is still starting
- **WHEN** a source file changes before the runner starts
- **THEN** the runner doesn't start and the app stops.

### Requirement: Live app keeps its own data

The live app SHALL use a state directory and database that no other start opens, including a read-only start for the same server. A start SHALL refuse a state directory made for the other kind.

#### Scenario: Read-only start for the same server

- **GIVEN** a stopped live app with an approved run
- **WHEN** `pnpm dev` starts read-only for the same server with a development key
- **THEN** the live app's batches and runs aren't there, so none can be started, resumed or approved.

#### Scenario: State directory of the other kind

- **GIVEN** `INTAKE_APP_STATE` naming the live app's directory
- **WHEN** `pnpm dev` starts read-only
- **THEN** it refuses and changes nothing.

### Requirement: Interrupted designation can be finished

Running the designation command again with the same settings SHALL finish one that stopped part-way. When a finished designation's gate has since been deleted, the command SHALL refuse and make no new gate.

#### Scenario: Stopped before the end

- **GIVEN** a designation that was killed after it was recorded
- **WHEN** the command runs again with the same settings
- **THEN** the live app can start, and the server has one designation.

#### Scenario: Gate deleted later

- **GIVEN** a live app that has started before, and whose gate was deleted
- **WHEN** the designation command runs
- **THEN** it refuses and no gate exists.

### Requirement: Commands that wipe development data pause the app

With `--write`, `pnpm dev:wipe-batches`, `pnpm dev:inventree:reset` and `pnpm dev:clean` SHALL pause each running app whose data they remove, SHALL change nothing until its processes have exited, and SHALL let it start again when they end for any reason. They SHALL refuse, pausing and changing nothing, when such an app is live, still starting or otherwise can't be paused. Without `--write` they SHALL pause nothing.

#### Scenario: Batches wiped while the app runs

- **GIVEN** `pnpm dev` is running and ready
- **WHEN** the developer runs `pnpm dev:wipe-batches --write`
- **THEN** the app stops, the batches are removed, and the same `pnpm dev` reports ready again without them

#### Scenario: The command dies

- **GIVEN** an app paused for a command
- **WHEN** the command is killed
- **THEN** the app starts again

#### Scenario: Live app

- **GIVEN** a running live app
- **WHEN** a command that would remove its data runs with `--write`
- **THEN** it refuses, and the live app keeps running with its data

#### Scenario: Stopped while paused

- **GIVEN** an app paused for a command, whose run booted the VM
- **WHEN** the developer presses Ctrl-C in `pnpm dev`
- **THEN** the VM is stopped and the app does not start again

### Requirement: A batch wipe leaves the app able to write

`pnpm dev:wipe-batches --write` SHALL set aside the witness files of an app that writes to the local InvenTree or the built-in mock, after the batches are removed, and MUST NOT delete one. For any other app that has witness files it SHALL refuse before anything is removed and say what the developer can do. Without `--write` it SHALL say which of these would happen.

#### Scenario: Wiped after writing to the local InvenTree

- **GIVEN** an app that has written to the local InvenTree
- **WHEN** the developer runs `pnpm dev:wipe-batches --write`, then approves a new lot
- **THEN** the lot is written, and the earlier witness files are kept in a separate folder

#### Scenario: Stopped after the batches are removed

- **GIVEN** a wipe that stopped before every witness file was set aside
- **WHEN** the app next tries to write
- **THEN** it refuses, until the developer runs the wipe again

#### Scenario: Another InvenTree was written to

- **GIVEN** an app that has written to an InvenTree other than the local one or the mock
- **WHEN** the developer runs `pnpm dev:wipe-batches --write`
- **THEN** it refuses, and the batches and witness files are unchanged

### Requirement: Local sign-in needs one setting

With the local development InvenTree and `INTAKE_ACCESS_MODE=inventree-login`, the launcher SHALL use the sign-in client that InvenTree's own setup registered, unless a client ID is set. It MUST NOT print the client secret, or write it to a secrets directory the operator named.

#### Scenario: Only the mode is set

- **GIVEN** the local development InvenTree and no other sign-in setting
- **WHEN** `pnpm dev` starts
- **THEN** the seeded owner account can sign in.

#### Scenario: The local InvenTree was reset

- **GIVEN** an app that has started with sign-in before
- **WHEN** the local InvenTree is reset and `pnpm dev` starts again
- **THEN** sign-in uses the new client.

#### Scenario: The operator's own secrets directory

- **GIVEN** `INTAKE_SECRETS_DIR` and no client ID
- **WHEN** `pnpm dev` starts
- **THEN** it refuses, naming both settings, and the directory is unchanged.

### Requirement: Local InvenTree login returns to the authorise prompt

When a sign-in reaches the local development InvenTree in a browser that isn't logged in there, logging in with a password SHALL lead to InvenTree's authorise prompt for that sign-in. The return address MUST be InvenTree's own authorization page.

#### Scenario: Not logged in to InvenTree

- **GIVEN** a browser logged out of both Bench Intake and the local InvenTree
- **WHEN** the user presses **Sign in with InvenTree** once and logs in
- **THEN** the authorise prompt opens, and accepting it completes the sign-in.

#### Scenario: Another return address

- **GIVEN** a login link whose return address isn't the authorization page
- **WHEN** it is opened
- **THEN** InvenTree handles it as it does without the rule.

### Requirement: Guided setup saves a checked server

`pnpm dev:connect` SHALL ask for an InvenTree's address, sign-in client and tokens, check each against that server, and save them under a name only when every check has passed. It SHALL show what to enter in InvenTree before asking for the client. Secrets MUST NOT be shown, logged, passed on a command line, or sent to any address but the one given. Without `--server` the name SHALL be `default`.

#### Scenario: First server

- **GIVEN** an InvenTree with sign-in on, a registered client, and a reader with the needed permissions
- **WHEN** the operator answers each question
- **THEN** the server is saved as `default` in files only they can read, and `pnpm dev` in that checkout starts with it and asks browsers to sign in.

#### Scenario: Wrong client secret

- **GIVEN** a client secret that InvenTree refuses
- **WHEN** it is entered
- **THEN** the command says the client was refused and asks again, and nothing is saved.

#### Scenario: Sign-in is off in InvenTree

- **GIVEN** an InvenTree without its sign-in provider turned on
- **WHEN** its address is entered
- **THEN** the command says how to turn it on, and asks for no secret.

#### Scenario: Stopped part-way

- **GIVEN** a saved server, and a second run for the same name stopped before its last check
- **WHEN** `pnpm dev` next starts
- **THEN** it uses the server as it was saved before.

#### Scenario: Address changed for a saved name

- **GIVEN** a saved server
- **WHEN** the command runs again for its name and another address is entered
- **THEN** every secret is asked for again, and none of the saved ones is sent to the new address.

#### Scenario: Settings that hide the new server

- **GIVEN** a checkout whose env file chooses the local InvenTree
- **WHEN** the command saves a server there
- **THEN** it names the setting to remove before plain `pnpm dev` uses the server.

#### Scenario: Server in use

- **GIVEN** an app starting or running with a saved server
- **WHEN** the command runs for its name
- **THEN** it refuses, and the app is unaffected.

#### Scenario: No terminal

- **GIVEN** input that isn't a terminal
- **WHEN** the command runs
- **THEN** it refuses and asks for nothing.

### Requirement: Saved servers can receive approvals

For a server that approvals may add records to, `pnpm dev:connect` SHALL also ask for and check a writer that is a different user, and SHALL offer to designate the server by having the operator retype its address. A saved server MUST NOT become writable without that designation.

#### Scenario: Designated while connecting

- **GIVEN** a checkout that may run a live app
- **WHEN** the operator allows approvals to add records and retypes the address
- **THEN** `pnpm dev` starts that server as a live app.

#### Scenario: Designation refused

- **GIVEN** a checkout with uncommitted source
- **WHEN** the operator retypes the address
- **THEN** designation is refused, the server stays saved, and `pnpm dev` refuses to start it until it is designated.

#### Scenario: Writer token replaced

- **GIVEN** a designated server
- **WHEN** the command runs again with a new token for the same writer
- **THEN** the server is saved, stays designated and needs no further step.

#### Scenario: Reader and writer are one user

- **GIVEN** a writer token that belongs to the reader
- **WHEN** it is entered
- **THEN** the command refuses it and asks again.

### Requirement: The server to use is chosen in a fixed order

The launcher SHALL use the server named with `--server` or `INTAKE_SERVER`; otherwise the inventory its settings choose; otherwise the server last connected in this checkout; otherwise the mock. It SHALL name the saved server it uses. A saved server MUST NOT override a setting that asks for read-only access. The launcher MUST NOT fall back to another inventory when a chosen server is missing or unreadable.

#### Scenario: Another checkout

- **GIVEN** a server connected in one checkout
- **WHEN** `pnpm dev` starts in another with no settings
- **THEN** it uses the mock.

#### Scenario: Settings choose the local InvenTree

- **GIVEN** a checkout with a saved server and `INTAKE_USE_LOCAL_INVENTREE=true`
- **WHEN** `pnpm dev` starts
- **THEN** it uses the local InvenTree, and says the saved server isn't used and why.

#### Scenario: Named server with other settings

- **GIVEN** the same checkout
- **WHEN** `pnpm dev --server default` starts
- **THEN** it uses the saved server, and names the settings it ignores.

#### Scenario: Read-only asked for

- **GIVEN** a default server that is designated for writing
- **WHEN** `pnpm dev` starts with `INTAKE_INVENTREE_READ_ONLY=true`, in the env file or the shell
- **THEN** it starts that server read-only, with no writer token and nothing that can write.

#### Scenario: Mistyped option

- **GIVEN** a checkout with a default server
- **WHEN** `pnpm dev --sever other` runs
- **THEN** it refuses the option and starts nothing.

#### Scenario: Saved server damaged

- **GIVEN** a default server with a missing token file
- **WHEN** `pnpm dev` starts
- **THEN** it refuses, naming the server and the command that repairs it, before any service starts.
