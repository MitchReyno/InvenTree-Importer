# Remove six unused package scripts

## Problem and intended outcome

Six pnpm scripts repeat another command or have no user. One of them, `agents:reap`, also keeps a second mode in the launcher and the session worker. The outcome is a shorter script list and one way to start the worker, with no check lost.

## Change identity and linked items

- Canonical change name: `remove-unused-package-scripts`. It has no BI number.
- Related changes: [BI-011](../2027-01-02-bi-011-remove-unused-legacy-code/proposal.md) removes unused legacy code in the apps. It doesn't cover these scripts.

## Current behavior and evidence

| Script                | Where         | Why it can go                                                                                |
| --------------------- | ------------- | -------------------------------------------------------------------------------------------- |
| `agents:reap`         | root          | `pnpm dev` runs the same held-slot check at startup (`requireFreeCapacity`)                  |
| `test:dev`            | root          | `test:tooling` runs every file it lists                                                      |
| `test:intake:pg`      | root          | An alias for the intake server's `test:pg`                                                   |
| `preview:attachments` | intake-server | A manual fixture page that no guide mentions                                                 |
| `media:decode`        | intake-server | Deployment and tests start `src/media/worker-main.ts` directly                               |
| `media:gc`            | intake-server | Tests start `src/media/gc-main.ts` directly, and no guide or deployment file uses the script |

## Scope and non-goals

Remove the scripts and whatever exists only for them: the launcher's `--reap-agents` mode, `INTAKE_AGENT_RECOVER_ONLY`, the "Operator reap check" requirement and `part-attachment-browser.ts`.

These stay: the startup check, `recheckSettledCapacity`, the `agent_reap_*` codes and their table of reasons, every test file `test:dev` listed, `test:pg`, `tests/support/part-attachment.ts`, `preview:manual`, and both media entry points. No old name is kept as an alias.

## Reuse and dependency assessment

Not applicable. This only removes code.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `development-launcher`: the "Operator reap check" requirement is removed.

## Impact and dependencies

Developers lose the check that frees held slots without starting the app. Starting the app does the same. No stored data, API or deployment changes.

The pull request is stacked on `feat/dev-clean`, which edits the same script list and launcher guide. The rename pull request below that one already removed the root `test:intake:pg` script.

## Open decisions and assumptions

None. Mitch chose the six scripts.
