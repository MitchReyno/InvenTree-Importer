## MODIFIED Requirements

### Requirement: Processing switches select the profile

The development launcher SHALL select the processing profile from `INTAKE_USE_MOCK_AI_AGENTS` (default true) and `INTAKE_RUN_AGENTS_IN_VM` (default false), and SHALL pass to the API and worker children only the resulting existing profile ID and the synthetic route (`local` or `bridge`). Every profile it can select runs agent sessions and seals `bench-intake-input/7` stage inputs, and the session worker is the only processing worker it starts.

#### Scenario: Profile table

- **GIVEN** each combination below, with other switches at their defaults
- **WHEN** the launcher resolves the profile
- **THEN** it selects:

| Mock agents | VM    | Profile                                     |
| ----------- | ----- | ------------------------------------------- |
| true        | false | `synthetic-session/1` on the host           |
| true        | true  | `synthetic-session/1` through the VM bridge |
| false       | false | `native-agent/3`                            |
| false       | true  | `shared-vm-agent/4`                         |

#### Scenario: Defaults

- **GIVEN** no processing switches
- **WHEN** `pnpm dev` starts
- **THEN** the profile is `synthetic-session/1` on the host, and the startup output names it.

#### Scenario: VM pairing required

- **GIVEN** `INTAKE_RUN_AGENTS_IN_VM=true` with an explicit `INTAKE_VM_PORT` that is not a port from 1 to 65535
- **WHEN** the launcher resolves the profile
- **THEN** it refuses with `invalid_vm_launch_setting` before any setup, naming `INTAKE_VM_PORT`.

#### Scenario: VM pairing defaults

- **GIVEN** `INTAKE_RUN_AGENTS_IN_VM=true` without `INTAKE_VM_PAIR` and `INTAKE_VM_PORT`
- **WHEN** the launcher resolves the profile
- **THEN** it uses the default pairing directory and port 14313 instead of refusing.

#### Scenario: VM credential management

- **GIVEN** `INTAKE_RUN_AGENTS_IN_VM=true` or the VM switch off
- **WHEN** the UI process starts
- **THEN** it proxies no `/personal-runner` path; credential changes go through the intake API.

#### Scenario: Children share the route

- **GIVEN** the default switches
- **WHEN** `pnpm dev` starts
- **THEN** the API and session worker children both receive `synthetic-session/1` and the `local` route through their environment allowlists.

#### Scenario: Unsupported combination

- **GIVEN** each combination of mock agents and VM
- **WHEN** `pnpm dev` validates the settings
- **THEN** each one maps to a profile in the table and none is refused as unsupported.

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

### Requirement: Launcher brings up the VM, tunnels and relays

When it manages the VM, the launcher SHALL, before the agent worker starts, boot the named Lima instance if it is not running (recording that this run booted it), and start four relays on `INTAKE_VM_PORT`, one per provider route: Claude subscription (`INTAKE_VM_CLAUDE_SUBSCRIPTION=1`), Codex subscription (`INTAKE_VM_CODEX_SUBSCRIPTION=1`), Claude API key and Codex API key (`INTAKE_VM_API_KEY_PROVIDER=claude` or `codex`). Each relay SHALL carry only its own route's flag and SHALL run with built-in tools (`INTAKE_VM_BUILTIN_TOOLS=1`). It SHALL NOT forward ports 14315 or 14317, and SHALL NOT open an SSH tunnel for credential management. The development UI SHALL NOT proxy `/personal-runner/claude` or `/personal-runner/codex`.

#### Scenario: Stopped VM

- **GIVEN** the named VM is stopped
- **WHEN** `pnpm dev` starts with VM management
- **THEN** it boots the VM, then starts the four relays, and the app reports ready

#### Scenario: Relays without tools

- **GIVEN** real agents in the VM with VM management on, under any setting
- **WHEN** the launcher starts the relays
- **THEN** each of the four relays runs with its own route's flag (a subscription flag or `INTAKE_VM_API_KEY_PROVIDER`, never both) and the built-in tools flag, and none runs without tools

#### Scenario: Credential paths are not proxied

- **GIVEN** `INTAKE_RUN_AGENTS_IN_VM=true` or the VM switch off
- **WHEN** the UI process starts
- **THEN** it does not proxy `/personal-runner/claude` or `/personal-runner/codex`

#### Scenario: VM fails to boot

- **GIVEN** the named instance does not exist or `limactl start` fails
- **WHEN** `pnpm dev` starts with VM management
- **THEN** startup fails with `vm_start_failed` and no application service is started
