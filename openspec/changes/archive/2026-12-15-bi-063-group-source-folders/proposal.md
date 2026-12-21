# Change proposal

## Problem and intended outcome

Several source folders hold 50 to 125 files directly, so finding the files of one feature means scanning a long flat list. The file names already show the groups: `Brief*`, `Match*`, `credential-*`, `raw-output*`.

This change moves those groups into subfolders named for their responsibility. Each move is a rename with import rewrites and no other code change, and every test still runs with the same outcome.

## Change identity and linked items

- Change: `bi-063-group-source-folders`.
- Linked item: BI-063 in [the functionality index](https://github.com/MitchReyno/InvenTree-Importer/blob/40142e3c56c71979c13ca30a4faa0a2cd71f01b1/docs/PLANNED_FUNCTIONALITY.md), which owns its status, priority and size.
- Fixes no known issue.

## Current behavior and evidence

Files directly in each folder on `main` at `fcdd32ef2`, tests included (`git ls-tree -r --name-only`):

| Folder                               | Files | Existing subfolders                              |
| ------------------------------------ | ----- | ------------------------------------------------ |
| `frontend/src/components/processing` | 125   | `fixtures`                                       |
| `frontend/src/components/ui`         | 124   | `fixtures`                                       |
| `intake-server/src/processing`       | 99    | `match`                                          |
| `intake-server/src/agents`           | 98    | `model-catalog`, `session`, `shared-vm`, `tools` |
| `intake-server/src/media`            | 91    | none                                             |
| `intake-server/src/agents/shared-vm` | 86    | none                                             |
| `intake-server/src/agents/session`   | 61    | none                                             |
| `contracts/src`                      | 57    | `testing`                                        |
| `intake-server/src/review`           | 50    | none                                             |
| `intake-server/src/capture`          | 49    | none                                             |
| `intake-server/src/execution`        | 46    | `attachments`, `effects`                         |

`media-decoder/src/chip-logos/logos` holds 483 files, but they are the reference logo set and stay as they are.

The frontend guidelines already ask for components "grouped by responsibility" under `frontend/src/components/`. The intake server already has subfolders of this kind (`processing/match`, `agents/tools`).

## Scope and non-goals

In scope, in this order:

1. `frontend/src/components/processing`.
2. `intake-server/src/agents/shared-vm`.
3. `intake-server/src/agents` (top level), `intake-server/src/media` and `intake-server/src/processing`, once BI-052 (`bi-052-intake-services-and-repositories`) is archived.

Recorded as candidates, not planned here ([design](design.md#candidates-not-planned-here) gives the groups seen in each):

- `frontend/src/components/ui`, `contracts/src`, `intake-server/src/agents/session`, `intake-server/src/review`, `intake-server/src/capture` and `intake-server/src/execution`.

Non-goals:

- Any change to behaviour, exports or file names, or to file contents beyond import paths and paths a moved file works out from its own location.
- Splitting or merging files, and renaming a file to drop its prefix.
- Barrels for the new folders.
- Rules or lint for folder size. Review decides when a folder needs grouping.

## Reuse and dependency assessment

No package is relevant: this is file moves and import rewrites. `git mv`, TypeScript, ESLint's import rules and the existing tests are the tools. The intake moves reuse `pnpm tier:reports` to compare each shard's cases before and after. The move script is a throwaway kept outside the repository; BI-061 deleted its own move tooling once its moves were done, for the same reason.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. The change declares `skip_specs: true`.

## Impact and dependencies

- Every file that imports a moved file gets a new import path. Open pull requests that touch a moved folder take a merge of `main` afterwards; each move PR's body lists the mapping.
- Files named by path in configuration and docs are updated in the move's own PR: `knip.json`, `intake-server/clock-rule.json`, `intake-server/scripts/build-guest.cjs`, `tooling/test-budgets/allow.json`, `intake-server/tests/placement.json`, the `file` entries of `intake-server/table-ownership.json`, the deployment tooling and active plans.
- BI-052 owns moves inside the intake-server modules while it is open. Its session was told on 2026-12-15 and answered that it will not take these folders: task 3 here does them after BI-052's archive PR merges. It does not touch `agents/shared-vm`, so task 2 need not wait.
- `bi-055-inject-the-clock` (BI-055) edits `clock-rule.json`. Its session answered on 2026-12-15: task 2 runs after its #903 merges and before its PR-E starts.

## Open decisions and assumptions

- Whether the clock rule's `entryPoints` list should match by pattern is open for Mitch. Each move updates the list by path meanwhile.
- Assumed: one level of subfolders is enough for every folder in scope.
