# Pause `pnpm dev` for commands that wipe its data

## Problem and intended outcome

`pnpm dev:wipe-batches`, `pnpm dev:inventree:reset` and `pnpm dev:clean` refuse while `pnpm dev` runs. Mitch asked to run them without stopping it. Each should pause the app, do its work, and leave the app running again in the same terminal.

## Change identity and linked items

- Canonical change name: `pause-dev-for-resets`. It has no BI number.
- Related changes: the commands came with #978, #1733 and #1735. No active change covers them.

## Current behavior and evidence

- The supervisor in `tooling/dev.cjs` holds `supervisor.lock` for its whole run. The wipe needs that lock, and the reset refuses while a `local-inventree` app holds one.
- A reset replaces the InvenTree tokens, which the supervisor reads once at startup. A reset without `--keep-app` also moves the app to a new state folder. So the app has to start from the beginning again, not only restart its services.

## Scope and non-goals

- With `--write`, each of the three commands pauses a running app and starts it again. Without it, nothing is paused.
- A live app is never paused. Its data is a record to keep, so the commands refuse as they do now.
- An app that is still starting, or from an older version, can't be paused, and the commands refuse.
- Out of scope: wiping without a restart, and [#1734](https://github.com/MitchReyno/InvenTree-Importer/issues/1734), where a batch wipe alone leaves an app unable to write.

## Reuse and dependency assessment

The pause uses Node's own Unix sockets and the supervisor's existing shutdown and startup. No package is needed for one request between two local processes.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `development-launcher`: adds "Commands that wipe development data pause the app".

## Impact and dependencies

Development tooling only. Running agent turns stop, as they do on Ctrl-C. Open pages lose the app until it is back.

## Open decisions and assumptions

None.
