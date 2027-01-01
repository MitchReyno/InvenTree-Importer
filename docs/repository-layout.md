# Repository workspace and runtime paths

**Purpose** — Resolve workspace commands and paths across package boundaries.

**Include** — Where projects, configuration, overrides and retained data live, including how the caller’s working directory affects path resolution.

**Exclude** — Follow [local development](development.md) for service startup, environment settings and recovery procedures.

Run workspace commands from the repository root. Python code, importer configuration and tests live in `backend/`.
Bench Intake’s React client lives in `frontend/` and its API and workers in `intake-server/`. Shared docs, CI, mirrored skills and custom agents live at root.

## Setup and commands

Use the [workspace prerequisites](../README.md#requirements). Keep the Node and pnpm versions aligned with `.node-version` and the root `packageManager` field.

From the repository root:

```sh
uv sync --project backend --locked
pnpm install --frozen-lockfile
pnpm dev                     # local Bench Intake app
pnpm build                   # frontend build
pnpm typecheck
pnpm lint                    # workspace checks
pnpm test                    # frontend, intake fast suite and backend without TUI
pnpm backend --help          # invimport CLI
pnpm demo --help             # loopback fake service demo
pnpm workflow-sync
pnpm test:scanner            # installs scanner extra, runs scanner/TUI tests
pnpm test:all
```

`uv sync --project backend` creates `backend/.venv`. Do not move or reuse an old root `.venv`; it can remain untracked while uv creates the new environment.
`cd backend && uv run invimport ...` also works. Tests from root should use `uv run --project backend pytest backend/tests`; selecting a uv project does not change the subprocess working directory.
Root pnpm scripts select the proper Python cwd and config automatically. An editable CLI install is `uv tool install --editable ./backend`; its package name and command stay the same.
The root has a single pnpm lockfile and the frontend owns its dependencies/scripts.

In a new Git worktree, run `pnpm install --frozen-lockfile --offline`. Do not link or copy `node_modules` from another checkout: packages link `@invimport/contracts` from their own `node_modules`, so they would use that checkout's contracts.

## Existing local data is retained

No environment, cache, import data or journal is migrated, copied or deleted. Source/editable installs recognize only their own exact `backend/src/invimport` relationship plus the root workspace markers.
They do not search cwd/ancestors for an arbitrary repository. A legacy flat source layout remains supported.

| Input/state                                                         | Relocated checkout behavior                                                                     |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Omitted `.env`                                                      | Root `.env`, anchored to package source, from any cwd                                           |
| Omitted importer config                                             | `backend/config/`, anchored to package source                                                   |
| Omitted cache directory                                             | Root `.cache/` from root or `backend/`; other cwd retains cwd-relative behavior                 |
| Omitted scanner pending export directory                            | Root `.local_imports/` from root or `backend/`; other cwd retains cwd-relative behavior         |
| Explicit relative import, config, env, cache or scanner export path | Relative to the actual caller cwd, without aliasing                                             |
| Platform execution/scanner state                                    | Existing platform directory, unchanged                                                          |
| `INVIMPORT_STATE_DIR`                                               | Existing absolute-only validation and exact chosen namespace, unchanged                         |
| Demo workspace                                                      | Explicit workspace, private fake data/config/home/state; inherited credentials/proxies stripped |

Run real imports from root as before when using `.local_imports/...` arguments. From `backend/`, an explicitly supplied import path must be `../.local_imports/...`.
Direct Python library calls retain cwd; only omitted managed defaults use the backend-to-root data alias. No process-wide chdir or data migration is performed.
The inventory wipe script's omitted backup directory remains root `backups/`.

## Installed distributions

The wheel still contains the `invimport` package only, without config, tests, scripts, frontend or repository `.env`. Outside a source checkout its default config/env fallback remains package-relative as before; supply explicit `--config` and `--env-file` when those defaults are absent.
It does not adopt an unrelated nearby workspace.

See the [shared architecture](../ARCHITECTURE.md) and [backend architecture](../backend/ARCHITECTURE.md) for application/execution boundaries.
