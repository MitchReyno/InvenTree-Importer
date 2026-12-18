# Capability delta

## MODIFIED Requirements

### Requirement: Processing switches select the profile

The development launcher SHALL select the processing profile from `INTAKE_USE_MOCK_AI_AGENTS` (default true), `INTAKE_RUN_AGENTS_IN_VM` (default false) and `INTAKE_VM_AGENT_TOOLS` (default true), and SHALL pass to the API and worker children only the resulting existing profile ID and the synthetic route (`local` or `bridge`). Every profile it can select runs agent sessions, and the session worker is the only processing worker it starts.

#### Scenario: Profile table

- **GIVEN** each combination below, with other switches at their defaults
- **WHEN** the launcher resolves the profile
- **THEN** it selects:

| Mock agents | VM    | Other       | Profile                                     |
| ----------- | ----- | ----------- | ------------------------------------------- |
| true        | false |             | `synthetic-session/1` on the host           |
| true        | true  |             | `synthetic-session/1` through the VM bridge |
| false       | false |             | `native-agent/2`                            |
| false       | true  | tools false | `shared-vm-agent/1`                         |
| false       | true  | tools true  | `shared-vm-agent/4`                         |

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

- **GIVEN** each combination of mock agents, VM and VM tools
- **WHEN** `pnpm dev` validates the settings
- **THEN** each one maps to a profile in the table and none is refused as unsupported.

#### Scenario: Drain then switch

- **GIVEN** VM tool sessions, with `INTAKE_VM_AGENT_DRAIN` set to any non-empty value
- **WHEN** `pnpm dev` starts
- **THEN** it refuses with `retired_development_setting` and starts nothing.

#### Scenario: Switch before the drain completes

- **GIVEN** mock agents off, VM on and VM tools on
- **WHEN** `pnpm dev` starts
- **THEN** the children receive `shared-vm-agent/4`, and no start step sets, reads or waits on a drain.

### Requirement: Switch values and retired names

Each switch SHALL accept `true`, `false`, `1` or `0` in any letter case, and treat an empty value as unset. The launcher and `pnpm codex:login` SHALL refuse the retired names `INTAKE_TARGET_PROFILE`, `INTAKE_PROCESSING_PROFILE`, `INTAKE_READ_ORIGIN`, `INTAKE_DEV_API_KEY`, `INTAKE_PERSONAL_MANAGEMENT`, `INTAKE_USE_AGENT_SESSIONS` and `INTAKE_VM_AGENT_DRAIN`. Each name that has a replacement SHALL be reported with it. `INTAKE_PERSONAL_MANAGEMENT`, `INTAKE_USE_AGENT_SESSIONS` and `INTAKE_VM_AGENT_DRAIN` SHALL be reported as unused, and `INTAKE_PERSONAL_MANAGEMENT` SHALL NOT be reported as replaced by `INTAKE_RUN_AGENTS_IN_VM`. The replacement reported for `INTAKE_PROCESSING_PROFILE` SHALL name only switches that still exist.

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

### Requirement: Operator reap check

`pnpm agents:reap` SHALL run the same held-capacity check the agent worker runs at startup, for the configured development database and with the same VM side `pnpm dev` would start, without starting the app. It SHALL print each slot it released and each it kept with its reason, exit successfully only when nothing remains held, and stop what it started. It SHALL refuse while another `pnpm dev` is running.

#### Scenario: A stale slot is confirmed gone

- **GIVEN** `pnpm dev` is stopped and a slot is held by a VM turn whose removal the guest confirms
- **WHEN** the developer runs `pnpm agents:reap`
- **THEN** it prints that the attempt's slot was released, exits 0, and the next `pnpm dev` starts

#### Scenario: A slot cannot be confirmed

- **GIVEN** a slot held by a turn the check cannot confirm
- **WHEN** the developer runs `pnpm agents:reap`
- **THEN** it prints the attempt and the reason, leaves the slot held, and exits non-zero with `agent_reap_confirmation_required`
