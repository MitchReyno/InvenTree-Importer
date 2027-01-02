# Bench Intake operator application

**Purpose** — Run and verify the React application for Bench Intake.

**Include** — Development entry points, local screenshot comparisons and checks for changes to the operator interface.

**Exclude** — See [architecture](ARCHITECTURE.md) for server state and [testing](TESTING.md) for choosing a Vitest project.

## Required reading

- **Always** [Root README](../README.md), [shared architecture](../ARCHITECTURE.md), [frontend architecture](ARCHITECTURE.md), [shared guidelines](../CODE_GUIDELINES.md) and [frontend guidelines](CODE_GUIDELINES.md).

## Setup and commands

Run these commands from repository root, using Node from `.node-version` and pnpm from root `packageManager`. Dependencies/scripts belong to `frontend/package.json`; the single lockfile and package-manager pin stay at root.

```sh
pnpm install --frozen-lockfile
pnpm dev:ui               # standalone Vite, no API proxy configured
pnpm typecheck
pnpm lint:frontend
pnpm test:frontend
pnpm build                # ignored frontend/dist production assets
pnpm dev:intake           # same-origin built UI + API; explicit capture DB setup required
```

### Screenshot diff

`pnpm screenshots:frontend` captures every page in `tests/fixtures/` in headless Chrome, in light and dark at 1440 and 390 px wide, and fails when any pixel differs from the recorded baseline.
It proves that a change, such as swapping literal values for equal tokens, leaves every screen pixel-identical.

```sh
pnpm screenshots:frontend -- --update        # record the baseline before the change
pnpm screenshots:frontend                     # compare after it; lists each changed shot
pnpm screenshots:frontend -- --out <dir>      # also write the shots and a .diff.png for each change
pnpm screenshots:frontend -- --only records   # limit to fixture pages whose name contains "records"
```

The script starts its own Vite server and needs Chrome (`CHROME_PATH` overrides its location). The baseline is local, in the gitignored `frontend/.screenshots/baseline`, so record it on the base commit before changing anything.
Each page is captured once its text and height stop changing. Captures freeze animations and transitions, hide the decorative masthead scene, and use CPU rasterisation, so an unchanged page is identical from run to run.
Screenshots are evidence for the PR description, not committed files.

### Unused code

`pnpm lint:unused` runs [knip](https://knip.dev) over every workspace package (configured in `knip.json` at the root) and fails when unused files, exports, types or dependencies grow beyond `tooling/unused-code/baseline.json`.
The baseline records unused code that predates the check, which BI-011 removes; it may only shrink, and a stale baseline fails until it is recorded smaller with `node tooling/unused-code/check.mjs --update-baseline`.
A change deletes the code it makes unused. Code kept for planned work stays with a tag naming that work: `/** @planned receive-against-existing-orders <why> */` on an export, or the same in a file's first comment to keep the whole file; a tag that names no change, `BI-NNN` or `task N.N` fails the check.

The root `pnpm lint`/`pnpm test` also run backend checks, which need the Python/uv setup in the [backend README](../backend/README.md).
Capture development needs no Python execution or real inventory services; see [explicit server setup and service ownership](../intake-server/README.md).
No production deployment is configured; a successful build does not deploy the application.

## Current and future scope

The visible `Dev mode` header button in development-key mode, the debug mode that shows diagnostics on demand, provider capability notices and the test-target note in Changes are intentional.
Component tests cover exact text scalars, human attribution, retained URL resume, revision conflicts and archive/resume, but jsdom alone is not end-to-end proof.
Before changing layout, read the [design system](../openspec/specs/ui-design-system/spec.md); preserve the user-approved current light/blue palette.

Root `pnpm dev` starts the [full local app](../docs/development.md), including a same-origin HTTP/WebSocket development proxy. Frontend edits need a page reload; server edits restart the owned API and workers. Standalone `dev:ui` does not provision services.
