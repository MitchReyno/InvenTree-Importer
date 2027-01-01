# InvenTree Importer workspace

**Purpose** — Start Bench Intake locally or find the Python importer.

**Include** — Workspace prerequisites, first launch, common checks and links to each application owner.

**Exclude** — For [VM provisioning](docs/development-vm.md) or [deployment](tooling/deployment/README.md), use the corresponding runbook before configuring real providers.

This repository contains the `invimport` Python importer and Bench Intake, the local application for capturing photos, proposing lots and reviewing inventory changes. From the repository root, [`pnpm dev`](#run-the-full-local-setup) runs that application on this machine. The importer stays the `invimport` CLI. Live model calls are a separate opt-in, through a native agent or the [VM agent runner](#vm-agent-runner).

| Start here                                      | Responsibility                                                                                           |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| [Backend README](backend/README.md)             | Python install/configuration, CLI/library usage, imports, synthetic demo, scanner and operational limits |
| [Frontend README](frontend/README.md)           | UI setup, development and checks                                                                         |
| [Intake server README](intake-server/README.md) | Executable bootstrap, exact contracts/SQL, testing tiers and owned local service ledger                  |
| [Shared architecture](ARCHITECTURE.md)          | Cross-application map, ownership and implemented boundaries                                              |
| [Shared code guidelines](CODE_GUIDELINES.md)    | Cross-language engineering, effects, validation and review                                               |
| [Repository layout](docs/repository-layout.md)  | Runtime paths, local data and source/installed-wheel behavior                                            |
| [Known issues](docs/KNOWN_ISSUES.md)            | Defects and technical debt tracked as GitHub issues, and how to file and connect them                    |
| [Technical debt](docs/tech-debt.md)             | What counts as debt, and how to register, rank, connect and track it as issues                           |
| [AGENTS.md](AGENTS.md)                          | Project workflow, mirrored skills/agents and required checks                                             |

## Layout and toolchains

```text
backend/       uv-managed Python package, config, scripts and tests
frontend/      React + TypeScript + Vite application and component tests
intake-server/ Fastify + PostgreSQL foundation, no product executor
contracts/     runtime schemas and generated OpenAPI/DTO/client
media-decoder/ decoder program run inside the pinned media container
docs/          operator and design documents
.agents/       mirrored project skills
.claude/       mirrored skills and Claude agents
.codex/        corresponding Codex agents
```

Applications have owning READMEs and architecture; backend, frontend and intake server have their own code guidelines, and intake adds [testing guidelines](intake-server/TESTING.md).
Shared guidance, CI, root pnpm control and documentation remain at repository root. Node dependencies/scripts live in their packages; root owns one pnpm lockfile.
Python retains its own backend uv lock and package identity. Use Python 3.12/uv and the Node/pnpm pins in `.node-version` and root `package.json`; follow each app README for installation.

## Run the full local setup

Run these commands from the repository root. `pnpm dev` starts Bench Intake at **<http://127.0.0.1:4330>**: the UI, API, apply worker, media decoder, Processing worker and a persistent fake inventory.
PostgreSQL and the decoder run in Docker. Ctrl-C stops those processes and keeps the database and app data. Targets, tailnet access, reload and native agents are documented in [local app development](docs/development.md).

### Requirements

- Node from `.node-version` and pnpm from the root `packageManager` field.
- Docker, with Compose 2.24 or later, for the shared database and the decoder image.
- Python 3.12 and [uv](https://docs.astral.sh/uv/), for the importer CLI and the commit hooks.

The VM agent runner also needs an Apple Silicon Mac, Lima 2.3 or later, and `limactl` on `PATH`. It uses a separate aarch64 Linux VM with its own Docker engine. Raspberry Pi and packaged-host installs are in the [deployment guide](tooling/deployment/README.md).

### Install

```sh
pnpm install --frozen-lockfile
uv sync --project backend --locked
```

When the checkout has no `.env` yet, copy the example. Keep an existing `.env` as it is: every setting has a default and explicit values win, so it keeps working. `-n` never overwrites a file:

```sh
cp -n .env.example .env
```

`.env` stays gitignored. The launcher reads it once at startup. Shell values win, including empty ones. The file is parsed as data, so write absolute paths and literal values. Restart `pnpm dev` after an edit.

The copied example sets nothing, so the app runs on the mock inventory with scripted agents. That start needs no vendor, inventory or model credentials; fill in only the credentials you need. The example shows every setting with its default.

### Start the app

Start Docker, then:

```sh
pnpm dev
```

Open <http://127.0.0.1:4330>. The first start builds the decoder image and creates a private namespace under `~/.local/state/bench-intake`.
By default, scripted agents show source-bound proposals and make no model calls, against a built-in mock inventory. Switches in `.env` choose the inventory, read-only access and real agents; see [choosing what the app runs](docs/development.md#choosing-what-the-app-runs).

To ask who is using the app, [set up signing in with InvenTree](docs/sign-in.md). To add approved records to a real InvenTree, [set up a live app](docs/live-app.md).

`pnpm dev --tailscale` also serves the app over HTTPS on this machine's tailnet. `pnpm dev:inventree up` starts a seeded local InvenTree at <http://127.0.0.1:4320>; set `INTAKE_USE_LOCAL_INVENTREE=true` in `.env` before `pnpm dev` to read from it.
Both are covered in [local app development](docs/development.md).

### VM agent runner

For real Processing sessions, follow [VM setup and sign-in](docs/development-vm.md) before enabling providers. The shared guest runs billable turns. Keep subscription tokens out of `.env`.

## Root commands

Use the pinned toolchains from the root. See [scripts](package.json) for the full list. Read [test isolation](intake-server/test-infrastructure.md#the-test-server) before database tests. Leave full intake integration and functional runs to CI.

```sh
pnpm dev                  # full retained local app at 127.0.0.1:4330
pnpm dev:ui               # standalone frontend development server
pnpm build                # frontend production assets
pnpm typecheck
pnpm lint                 # Python, frontend and Markdown
pnpm test                 # normal backend, frontend and fast intake tests
pnpm dev:intake            # standalone API with source-only reload; no workers
pnpm typecheck:intake      # contracts, media-decoder and intake-server
pnpm contracts:check       # generated OpenAPI/DTO/client drift
pnpm db:intake test:files src/header/routes.integration.test.ts  # disposable test database only
pnpm db:intake e2e         # build the UI and run the end-to-end journeys
pnpm backend --help        # unchanged invimport CLI
pnpm demo --help           # synthetic loopback demonstration commands
pnpm workflow-sync        # mirrored skill/agent consistency
pnpm test:scanner         # scanner extra and scanner/TUI suite
pnpm test:all              # normal/scanner, frontend and fast intake suites
```

`pnpm dev` is the local application above. The other root scripts delegate to one application boundary. The [backend guide](backend/README.md) documents explicit import approvals and limits.

Root `.env`, `.local_imports/`, caches and existing execution/scanner state are not moved or reset. Explicit relative arguments keep caller-cwd meaning.
Read the [layout guide](docs/repository-layout.md) before running commands from another cwd or supplying state/config overrides.
The default mock inventory and scripted agents need no vendor or inventory credentials.

## Commit hooks and CI

After `pnpm install --frozen-lockfile`, opt in to the local hook with `pnpm hooks:install`. [prek](https://prek.j178.dev/) runs the hooks in `.pre-commit-config.yaml`. The Ruff hooks also need `uv`, and run only when Python files are staged.
Hooks check staged files for merge conflicts, JSON/TOML/YAML syntax and large added files, format changed web/code files with Prettier, format and lint changed Python with Ruff, run ESLint when frontend code changes, and format/lint changed Markdown with remark.
The last hook, `impact-analysis`, refuses a commit until `pnpm impact ack` records an impact analysis pass over the staged changes; the [impact analysis guide](docs/impact-analysis.md) gives the steps, which changes skip only the surface search, and which skip the whole check.
They do not run tests, builds or typechecks. Toolchain executables must be on PATH when committing. Installation is explicit because Git worktrees share a hooks directory; installing in one worktree affects commits in the others too.
The installed hook runs the prek in the checkout that installed it, so install from the main checkout rather than a temporary worktree. Run `pnpm install --frozen-lockfile` and `pnpm hooks:install` there again after a prek upgrade, or if a commit fails because prek is not found.
A hook installed by the earlier Python `pre-commit` setup needs the same two commands once; until then it refuses commits with `Missing required key: rev` or `No module named pre_commit`.

Formatters can rewrite working files and cause the hook to fail with “files were modified”; inspect the diff, explicitly stage the intended changes, then retry.
Hooks never `git add` for you. prek temporarily sets unstaged edits aside and restores them; conflicting unstaged edits can cause it to roll back formatter fixes.
Keep that output visible and resolve deliberately rather than silently staging the whole file. Use `pnpm hooks:check` for all tracked files only when you intend a broad check: it can rewrite legacy Python and Markdown.
Routine commits enforce formatting on changed files, not a claim that all legacy files already comply.

### Formatting in CLI and VS Code

Follow [editor setup and CI selection](docs/workspace-checks.md) when configuring formatting, changing workflows or investigating skipped jobs. Check every selected job and review failures before merge.

## Initiative and contributions

`main` is the integration trunk. Target feature branches there. Work is planned as [OpenSpec changes](docs/openspec.md). Commit a change, push it and open a draft pull request before the first review round, and mark it ready only after a round finds nothing new. Each PR needs a fresh independent review of its exact head and passing selected checks, [except the advisory ones](docs/workspace-checks.md#before-merging), before it merges.

Read the shared and owning app code guidelines before writing, changing or reviewing code, as [AGENTS.md](AGENTS.md#read-the-code-guidelines-first) requires, and the owning architecture before changes.

Licensed under [GPLv3](LICENSE); see [third-party notices](THIRD-PARTY-NOTICES.md). DigiKey/InvenTree are their respective owners' trademarks; this independent tool is not affiliated with or endorsed by them.
Vendor API obligations and credential handling are described in the [backend guide](backend/README.md#using-the-digikey-api).

[Local app development](docs/development.md) covers `.env` configuration, fake, read-only and local InvenTree targets, source reload, retained data and native Processing.
The [deployment guide](tooling/deployment/README.md) covers packaged installs, image rollback and VM troubleshooting. Start by copying `.env.example` to `.env`; it documents every setting and its default.
