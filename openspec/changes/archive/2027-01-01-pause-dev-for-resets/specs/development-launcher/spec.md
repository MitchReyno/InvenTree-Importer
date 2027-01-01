# Capability delta

## ADDED Requirements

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
