# InvenTree Importer workspace

This repository contains the `invimport` Python importer and Bench Intake, the local application for capturing photos, proposing lots and reviewing inventory changes. From the repository root, [`pnpm dev`](#run-the-full-local-setup) runs that application on this machine. The importer stays the `invimport` CLI. Live model calls are a separate opt-in, through a native agent or the [VM agent runner](#vm-agent-runner).

| Start here                                      | Responsibility                                                                                           |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| [Backend README](backend/README.md)             | Python install/configuration, CLI/library usage, imports, synthetic demo, scanner and operational limits |
| [Frontend README](frontend/README.md)           | Scaffold setup, development, checks and current/future scope                                             |
| [Intake server README](intake-server/README.md) | Executable bootstrap, exact contracts/SQL, testing tiers and owned local service ledger                  |
| [Shared architecture](ARCHITECTURE.md)          | Cross-application map, ownership and implemented boundaries                                              |
| [Shared code guidelines](CODE_GUIDELINES.md)    | Cross-language engineering, effects, validation and review                                               |
| [Repository layout](docs/repository-layout.md)  | Runtime paths, local data and source/installed-wheel behavior                                            |
| [Technical debt register](docs/tech-debt.md)    | Ranked technical debt and improvement opportunities, with their status                                   |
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

Applications have owning READMEs and architecture; backend, frontend and intake server have their own code guidelines, and intake adds [testing guidelines](intake-server/TESTING.md). Shared guidance, CI, root pnpm control and documentation remain at repository root. Node dependencies/scripts live in their packages; root owns one pnpm lockfile. Python retains its own backend uv lock and package identity. Use Python 3.12/uv and the Node/pnpm pins in `.node-version` and root `package.json`; follow each app README for installation.

## Run the full local setup

Run these commands from the repository root. `pnpm dev` starts Bench Intake at **<http://127.0.0.1:4330>**: the UI, API, apply worker, media decoder, Processing worker and a persistent fake inventory. PostgreSQL and the decoder run in Docker. Ctrl-C stops those processes and keeps the database and app data. Targets, tailnet access, reload and native agents are documented in [local app development](docs/development.md).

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

Open <http://127.0.0.1:4330>. The first start builds the decoder image and creates a private namespace under `~/.local/state/bench-intake`. By default, scripted agents show source-bound proposals and make no model calls, against a built-in mock inventory. Switches in `.env` choose the inventory, read-only access and real agents; see [choosing what the app runs](docs/development.md#choosing-what-the-app-runs).

`pnpm dev --tailscale` also serves the app over HTTPS on this machine's tailnet. `pnpm inventree:dev up` starts a seeded local InvenTree at <http://127.0.0.1:4320>; set `INTAKE_USE_LOCAL_INVENTREE=true` in `.env` before `pnpm dev` to read from it. Both are covered in [local app development](docs/development.md).

### VM agent runner

Use this when a Processing session should run Claude or Codex inside the shared VM. `pnpm dev` runs the session coordinator from this checkout. The relay and the provider CLIs run in a Lima VM, from a private runner image. Subscription tokens are entered in the app.

You need Lima (`limactl`) and Docker on an Apple-silicon Mac. Then run:

```sh
pnpm vm:setup
```

It builds the app, guest and runner images, creates the VM `bench-agent` from `tooling/deployment/lima/agent.yaml`, loads the runner image, pairs the coordinator with the guest, installs the guest browser policy, sets up the guest's compressed swap and memory-pressure log, and starts both providers' guest services. The first run takes several minutes. It is safe to run again: each step is skipped when its result is already in place, and it never replaces a pairing, a provider sign-in or the VM's disk. A pairing found on one side only stops it with `vm_pairing_mismatch`, naming both places and changing neither. A VM it started is stopped at the end unless `INTAKE_VM_KEEP_RUNNING=true`.

The VM gets the template's 4 CPUs, 4 GiB of memory, which holds three agent turns at once, and a 20 GiB disk. Setup resizes an existing VM of another size while it is stopped, growing a smaller disk and keeping a larger one; a running one is left as it is, with a line saying to stop `pnpm dev`, run `limactl stop <vm>` and run setup again. The [deployment guide](tooling/deployment/README.md#sizing-the-agent-vm) has the sizing for other machines.

The pairing is in `vm-pair` in the development state directory (`~/.local/state/bench-intake` unless `INTAKE_DEV_STATE` says otherwise). Another VM name, guest directory, runner image tag or port can be set with `INTAKE_VM_NAME`, `INTAKE_VM_GUEST_DIR`, `INTAKE_VM_RUNNER_IMAGE` and `INTAKE_VM_PORT`, the same settings `pnpm dev` reads.

Turn on real agents in the VM in `.env`, then restart `pnpm dev` so it reads the file:

```dotenv
INTAKE_USE_MOCK_AI_AGENTS=false
INTAKE_RUN_AGENTS_IN_VM=true
```

`pnpm dev` boots the VM and starts the relays, and stops them with the app (the VM only if that run booted it); see [running the agent VM with the app](docs/development.md#running-the-agent-vm-with-the-app). Before the relays start it checks that the guest runner image matches the checkout, and rebuilds and reloads it, restarts the guest services and reinstalls the browser policy when they are out of date. It removes runner images that a newer one has replaced, so the VM's disk doesn't fill up over refreshes.

Sign in once, with `pnpm dev` running: the dialogs reach the VM through the app and the relays. On the Claude card in **Settings › Agents**, choose **Subscription token…**, paste a token from `claude setup-token`, choose **Check token** and then **Use this token**. The token stays out of `.env`. [Claude Code authentication](https://code.claude.com/docs/en/authentication#generate-a-long-lived-token) describes that command. On the Codex card, choose **Sign in to ChatGPT…**, approve the code it shows, and choose **Use this sign-in**. Then choose **Save changes**: a checked token or sign-in takes effect only when the page is saved. Enable device-code sign-in in [ChatGPT security settings](https://chatgpt.com/#settings/Security) first. Choose **Claude** or **Codex**, **Subscription**, and a model, then start a new Processing session.

VM sessions can search the web through their provider and, while **Settings › Agents › Web research › Allow public web pages** is on (the default), read public pages through each turn's egress proxy. `INTAKE_VM_AGENT_TOOLS=false` selects `shared-vm-agent/1`, the same VM with one guest turn and no tools.

**An existing setup** made by hand from an earlier version of this section: run `pnpm vm:setup` once with the same `INTAKE_VM_*` settings. It keeps your pairing and sign-ins, and replaces the guest services on the current runner image. A pairing directory elsewhere can stay where it is: set `INTAKE_VM_PAIR` to it.

#### Running the VM side yourself

Only with `INTAKE_VM_MANAGED=false` in `.env`. With management on, `pnpm dev` runs the relays itself. Prepare the VM with `pnpm vm:setup` as above, and start it with `limactl start "$vm"`. An unmanaged `pnpm dev` doesn't touch the VM: when the local runner image is older than the checkout it warns, and `pnpm vm:setup` refreshes it.

Start one relay per provider, each in its own terminal. A relay handles one turn at a time and keeps running. It retries until the coordinator is listening, so it can start before `pnpm dev`. Export the variables in that terminal first:

```sh
vm=bench-agent
export INTAKE_RUNNER_IMAGE=bench-intake-runner:personal
export INTAKE_VM_PORT=14313
guest_directory=$(limactl shell --workdir=/ "$vm" sh -c 'printf %s "$HOME/bench-intake-guest"')
```

```sh
INTAKE_VM_BUILTIN_TOOLS=1 INTAKE_VM_CLAUDE_SUBSCRIPTION=1 \
  node tooling/deployment/bridge/relay.mjs \
  "$vm" "$INTAKE_VM_PORT" "$guest_directory" "$INTAKE_RUNNER_IMAGE"
```

```sh
INTAKE_VM_BUILTIN_TOOLS=1 INTAKE_VM_CODEX_SUBSCRIPTION=1 \
  node tooling/deployment/bridge/relay.mjs \
  "$vm" "$INTAKE_VM_PORT" "$guest_directory" "$INTAKE_RUNNER_IMAGE"
```

Use another free loopback port when `14313` is already taken, and use that same port in `.env` and in both relays. Each tool turn's egress proxy allows the provider's hosts and keeps public pages off unless the turn's sealed web setting turns them on. Details and limits are in the [deployment guide](tooling/deployment/README.md#shared-vm-sessions-with-native-tools).

For `shared-vm-agent/1` (`INTAKE_VM_AGENT_TOOLS=false`), start each relay without `INTAKE_VM_BUILTIN_TOOLS=1`.

Signing in needs no forward: the Settings › Agents dialogs send their commands through the app and these relays.

## Root commands

After installing the application toolchains/dependencies as described in their READMEs, run from repository root:

```sh
pnpm dev                  # full retained local app at 127.0.0.1:4330
pnpm vm:setup             # prepare the agent VM; safe to rerun
pnpm codex:login          # Codex subscription login for this dev app's private home
pnpm dev:ui               # standalone frontend development server
pnpm build                # frontend production assets
pnpm typecheck
pnpm lint                 # Python, frontend and Markdown
pnpm test                 # normal backend, frontend and fast intake tests
pnpm dev:intake            # standalone API with source-only reload; no workers
pnpm typecheck:intake      # contracts, media-decoder and intake-server
pnpm contracts:check       # generated OpenAPI/DTO/client drift
pnpm db:intake test        # explicit owned local PostgreSQL qualification
pnpm db:intake test:functional # explicit synthetic DBOS functional qualification
pnpm db:intake e2e         # build the UI and run the end-to-end journeys
pnpm backend --help        # unchanged invimport CLI
pnpm demo --help           # synthetic loopback demonstration commands
pnpm workflow-sync        # mirrored skill/agent consistency
pnpm test:scanner         # scanner extra and scanner/TUI suite
pnpm test:all              # normal/scanner, frontend and fast intake suites
```

`pnpm dev` is the local application above. The other root scripts delegate to one application boundary. The [backend guide](backend/README.md) documents explicit import approvals and limits.

Root `.env`, `.local_imports/`, caches and existing execution/scanner state are not moved or reset. Explicit relative arguments keep caller-cwd meaning. Read the [layout guide](docs/repository-layout.md) before running commands from another cwd or supplying state/config overrides. The default mock inventory and scripted agents need no vendor or inventory credentials.

## Commit hooks and CI

After `uv sync --project backend --locked` and `pnpm install --frozen-lockfile`, opt in to the local hook with `pnpm hooks:install`. Hooks check staged files for merge conflicts, JSON/TOML/YAML syntax and large added files, format changed web/code files with Prettier, format and lint changed Python with Ruff, run ESLint when frontend code changes, and format/lint changed Markdown with remark. The last hook, `impact-analysis`, refuses a commit until `pnpm impact ack` records an impact analysis pass over the staged changes; the [impact analysis guide](docs/impact-analysis.md) gives the steps, which changes skip only the surface search, and which skip the whole check. They do not run tests, builds or typechecks. Toolchain executables must be on PATH when committing. Installation is explicit because Git worktrees share a hooks directory; installing in one worktree affects commits in the others too.

Formatters can rewrite working files and cause the hook to fail with “files were modified”; inspect the diff, explicitly stage the intended changes, then retry. Hooks never `git add` for you. Pre-commit temporarily stashes unstaged edits and restores them; conflicting unstaged edits can cause it to roll back formatter fixes. Keep that output visible and resolve deliberately rather than silently staging the whole file. Use `pnpm hooks:check` for all tracked files only when you intend a broad check: it can rewrite legacy Python and Markdown. Routine commits enforce formatting on changed files, not a claim that all legacy files already comply.

### Formatting in CLI and VS Code

Open the **repository root** in VS Code, install the recommended **Prettier – Code formatter** (`esbenp.prettier-vscode`), **ESLint** (`dbaeumer.vscode-eslint`) and **Ruff** (`charliermarsh.ruff`) extensions (Cursor uses the same ones), trust the workspace, and install dependencies with the commands above. Workspace settings select the locally pinned tools and enable format-on-save for JavaScript/JSX (including CJS/MJS), TypeScript/TSX (including CTS/MTS), JSON/JSONC, CSS and Python. Recommendations do not auto-install extensions; missing extensions/dependencies, an untrusted workspace or overriding editor settings can prevent formatting. Ruff paths cover the normal uv environment on Unix and Windows; custom `UV_PROJECT_ENVIRONMENT` users must point their editor's Ruff path at that environment. No global user settings are changed.

The ESLint extension uses the repository's own ESLint and the `eslint.config.*` nearest each file, so it shows the ESLint problems that `pnpm lint:frontend` and `pnpm lint:readability` report. It does not run the frontend's token, contrast and literal-colour checks, which `pnpm lint:frontend` also runs.

```sh
pnpm format                          # write eligible web/code files, not Python/Markdown
pnpm format:check                    # same web/code scope, report only; nonzero on drift
pnpm exec prettier --write frontend/src/App.tsx # individual web/code paths
pnpm format:python backend/src/invimport/example.py       # use actual changed paths
pnpm format:python:check backend/src/invimport/example.py # report only
pnpm format:markdown                 # existing remark workflow, repository-wide
pnpm test:formatting                 # real CLI/hooks in disposable Git fixtures
```

Prettier's root config is shared by CLI, editor and hook: single quotes, no semicolons, 100-column preferred code width, and embedded-template formatting off except for `.ts` and `.tsx` files under `frontend/src`, where it is set to `auto`. `.prettierignore` allows only the listed web/code extensions and excludes backend/spikes/docs, mirrored workflow assets, generated output, vectors, fixtures, migrations, the vendored guest browser seccomp profile and local/cache/build/worktree artifacts. This preserves original mockups/screenshots under `docs/bench-intake/reference/`, immutable SQL migrations, generated contracts and byte-sensitive evidence. It deliberately leaves fixture helper code outside Prettier too. Binary/media files are not formatter inputs. Do not use the editor's **Format Document (Forced)** to bypass ignores on preserved artifacts.

Ruff uses `backend/pyproject.toml` in CLI/editor/hook; the Python commands accept paths (without paths they scan the current directory). Formatter-specific excludes and the hook's `--force-exclude` protect evidence/generated/local-data paths without weakening lint. Existing Python is not mass-reformatted: format the files you change and inspect their mechanical diffs. This PR baselines eligible web/code sources, not every language in the repository. New preserved/generated locations must be added to the owning ignore policy before formatting them.

Markdown remains solely remark's responsibility, not Prettier's. VS Code disables Markdown format-on-save and enables soft wrapping; use the existing CLI/hook formatter. `pnpm lint:markdown` reports warnings without rewriting; `pnpm format:markdown` writes applicable Markdown. Both respect `.gitignore` and exclude local worktrees/review artifacts. Remark supports GitHub tables/task lists and keeps prose unwrapped, with no fixed line width. Existing Markdown lint findings are not bulk-fixed. HTML, YAML and SQL are not opted into code formatting; syntax hooks still check JSON/TOML/YAML. Existing generated-artifact drift checks retain their exact-byte contract.

GitHub Actions runs path-aware checks on every PR and pushes to `main` / `interactive-app`. **Changed paths** always tests the selector; **Closing references** (`closing-references.yml`) is the only check that reads the PR title and body, so editing them reruns only it (retargeting a PR's base is also an edit, and a rerun reuses the old merge commit, so push a new commit after retargeting); reusable **Test**, **Intake Tests** and **Lint** jobs run only relevant application/tooling checks. Backend, frontend, packages and each kind of intake test remain separately visible; frontend retains its typecheck/build. **Formatting** runs `pnpm format:check` whenever a Prettier-covered file, Prettier's configuration (including the editor, ignore and Git line-ending settings it is affected by) or a workspace dependency file changes. Intake-only code does not select the Python importer or the currently disconnected frontend; docs-only changes select Markdown, not server/backend tests. Workspace dependencies and CI changes conservatively select their consumers.

A modified `.py`, `.js`, `.mjs`, `.cjs`, `.ts`, `.mts` or `.cts` file whose change touches only comments skips its Test and Intake Tests jobs but keeps the static checks its path selects: TypeScript typecheck (**Lint / Typecheck**), lint (**Lint / TypeScript**), Prettier (**Lint / Formatting**) and shared workflow sync. A comment-only Python file anywhere in the repository also selects `ruff check` (**Lint / Backend**), which lints every Python file. CI runs no Python formatter or Python typecheck for any change. `.github/scripts/comment_changes.py` decides: scripts must parse cleanly with the TypeScript compiler pinned in `ci.yml` and keep every non-comment token spelled exactly, with the same line breaks before it, and Python must keep the same tokens and AST.

A change to the first line, a tool pragma anywhere in the file in any letter case (such as `@__PURE__`, `eslint-disable`, `@ts-` or `noqa`), any directive the TypeScript compiler parses (pragmas, triple-slash references and `@ts-ignore`/`@ts-expect-error`), `.tsx` and `.jsx` files, CI files, migrations, contract inputs and anything the classifier cannot read with certainty all count as code. Most tests that read a source file as text are not re-run for a comment-only change; the intake-server audits that scan server source (`event-kinds`, `session-failures` and `capture-boundaries`) run in **Lint / Typecheck** instead.

The intake server's tests are one group, **Intake Tests** (`intake-tests.yml`), with a check for each kind: **Intake Tests / Unit**, **Policy**, **Integration** and **Functional**. Unit and Policy are one job each and publish their own test speed report. Integration runs as four shards named **Integration (1/4)** to **(4/4)**, and Functional as four parallel shards plus **Functional (serial)**. The check named for the kind alone is the rollup: it publishes the shards' combined report and fails unless every shard passed. **Test / Packages and tooling** runs the contracts, tooling, test kit and media decoder checks.

Each integration and functional shard starts a fresh disposable PostgreSQL container (`tooling/intake-test-pg/start-ci.sh`) and uses explicit fake/sandbox settings, never Docker development credentials or root `.env`. See [testing tiers](intake-server/TESTING.md).

There is no aggregate required **CI** gate, `continue-on-error` or success-forcing job: every selected failure remains a workflow failure; unselected jobs skip natively. Repository ruleset 26298509 ("Require CI checks to pass") makes these checks required on `main`: **Changed paths**, **Closing references**, **Test / Backend**, **Test / Frontend**, **Test / Packages and tooling**, **Test / Shared workflow sync**, **Lint / Backend**, **Lint / Formatting**, **Lint / Markdown**, **Lint / TypeScript**, **Lint / Test obligations**, and **Intake Tests / Unit**, **Policy**, **Integration** and **Functional**. **Test / Frontend** is the rollup of **Test / Frontend other** and **Test / Frontend component**; those two jobs are not required by name. A change to a required check's name must change the ruleset in the same merge, and open pull requests then need `main` merged in before their checks match. **Test / End-to-end** ([e2e](e2e/README.md)) runs when the frontend or intake jobs do, or `e2e/` changes, but is not required yet. **Coverage** gathers what the test jobs measured and runs no tests; it is not required ([TESTING.md](TESTING.md#coverage)). **Lint / Test obligations** runs on every pull request and push, whatever changed; it fails on a violation and is required ([TESTING.md](TESTING.md#what-a-change-ships)). A job its path selection skips counts as passed there, so a skip is not coverage: the checks a change selects must pass before merge. A draft pull request also skips the heavier jobs its paths would select: Test backend, frontend other, frontend component, frontend, packages and end-to-end, every Intake Tests job and the deep profile. The tier baseline runs only on demand ([TESTING.md](TESTING.md#commands)). Lint, changed paths, closing references and shared workflow sync still run. Marking the pull request ready runs the skipped jobs, and a merge waits for that run. Do not reinstate the obsolete required aggregate or count skips as passing coverage. No application tests run in the local pre-commit hook.

## Initiative and contributions

`main` is the integration trunk. Target feature branches there. Work is planned as [OpenSpec changes](docs/openspec.md). Commit a change, push it and open a draft pull request before the first review round, and mark it ready only after a round finds nothing new. Each PR needs a fresh independent review of its exact head and passing selected checks before it merges. `interactive-app` was the trunk until [#32](https://github.com/MitchReyno/InvenTree-Importer/pull/32). [`archive/pre-interactive-app`](https://github.com/MitchReyno/InvenTree-Importer/tree/archive/pre-interactive-app) keeps the tip of `main` from before that cutover.

Read the shared and owning app code guidelines before writing, changing or reviewing code, as [AGENTS.md](AGENTS.md#read-the-code-guidelines-first) requires, and the owning architecture before changes. Keep future product/workflow plans explicitly labeled until implemented; the file-picker scaffold is not capture/approval, and the separate intake foundation is not an inventory executor or release-qualified deployment.

Licensed under [GPLv3](LICENSE); see [third-party notices](THIRD-PARTY-NOTICES.md). DigiKey/InvenTree are their respective owners' trademarks; this independent tool is not affiliated with or endorsed by them. Vendor API obligations and credential handling are described in the [backend guide](backend/README.md#using-the-digikey-api).

[Local app development](docs/development.md) covers `.env` configuration, fake, read-only and local InvenTree targets, source reload, retained data and native Processing. The [deployment guide](tooling/deployment/README.md) covers packaged installs, image rollback and VM troubleshooting. Start by copying `.env.example` to `.env`; it documents every setting and its default.
