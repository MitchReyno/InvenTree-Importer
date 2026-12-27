## MODIFIED Requirements

### Requirement: Launcher brings up the VM, tunnels and relays

When it manages the VM, the launcher SHALL, before the agent worker starts, boot the named Lima instance if it is not running (recording that this run booted it), and start four relays on `INTAKE_VM_PORT`, one per provider route: Claude subscription (`INTAKE_VM_CLAUDE_SUBSCRIPTION=1`), Codex subscription (`INTAKE_VM_CODEX_SUBSCRIPTION=1`), Claude API key and Codex API key (`INTAKE_VM_API_KEY_PROVIDER=claude` or `codex`). Each relay SHALL carry only its own route's flag, and every lane it offers SHALL run its turns in the tool worker. It SHALL NOT forward ports 14315 or 14317, and SHALL NOT open an SSH tunnel for credential management. The development UI SHALL NOT proxy `/personal-runner/claude` or `/personal-runner/codex`.

#### Scenario: Stopped VM

- **GIVEN** the named VM is stopped
- **WHEN** `pnpm dev` starts with VM management
- **THEN** it boots the VM, then starts the four relays, and the app reports ready

#### Scenario: Relays always carry tools

- **GIVEN** real agents in the VM with VM management on, under any setting
- **WHEN** the launcher starts the relays
- **THEN** each of the four relays runs with its own route's flag (a subscription flag or `INTAKE_VM_API_KEY_PROVIDER`, never both), and every lane each offers is a `tools` lane

#### Scenario: Credential paths are not proxied

- **GIVEN** real agents in the VM (`INTAKE_USE_MOCK_AI_AGENTS=false`, `INTAKE_RUN_AGENTS_IN_VM=true`) or the VM switch off
- **WHEN** the UI process starts
- **THEN** it does not proxy `/personal-runner/claude` or `/personal-runner/codex`

#### Scenario: VM fails to boot

- **GIVEN** the named instance does not exist or `limactl start` fails
- **WHEN** `pnpm dev` starts with VM management
- **THEN** startup fails with `vm_start_failed` and no application service is started
