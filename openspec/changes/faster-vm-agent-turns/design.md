# Design assessment

## Context and grounding

A VM turn's start-up runs through four owners:

- **The coordinator** asks a relay's lane offer for a guest and gates provider starts one at a time (`intake-server/src/agents/shared-vm/lane-offers.ts`, `startup-gate.ts`).
- **The relay** on the Mac starts the guest through `limactl shell` when the coordinator writes `go` (`tooling/deployment/bridge/relay.mjs`: `startLane`, `awaitStart`, `carryTurn`, `guestArgs`).
- **The guest launcher** in the VM starts the containers. On the tool route this is `tool-turn.sh`, which starts egress (Python), then the worker (`tool-worker.ts`), waits up to 15 s for the worker's socket, then starts the supervisor (`guest-main.ts`) attached to the relay's stdio. The plain route is one `docker run` of `guest-main.ts`.
- **The runner image** supplies the code (`tooling/deployment/images/runner.Dockerfile`), built `FROM` the app image's `runtime` stage. It copies `/app` with `src` as TypeScript and runs it through `tsx`.

The proposal's measurements show where the time goes. A cold `tsx` load of the turn code takes about 1.2 s, and every container is cold. An esbuild bundle takes about 0.6 s, of which a large part is the database packages. The first validator compile takes about 0.5 s. Each `docker run` takes about 0.3 s.

**Complexity.**

- **This change** is a build-and-launch change plus a pure module move. It adds a build stage, but no new architecture.
- **Prepared guests** (keeping a guest ready ahead of demand) are not part of this change. They moved to their own change, `prepared-vm-guests` (BI-036), to be planned once this change's measurements show what start-up time is left.

## Goals and constraints

- [Proposal](proposal.md): shorten the time from a turn asking for its guest to its provider being admitted, with turn behaviour, isolation and authority unchanged.
- **No spec change.** Guest behaviour is unchanged, so the main specs stay as written.
- **Unchanged contracts.** The lane protocol, startup gate, claim, removal proofs, probe rules and turn capacity are unchanged. The coordinator gains only timing log lines.
- **Unchanged containers.** Container flags, mounts, memory ceilings and network isolation are unchanged.
- **BI-022.** BI-022 is changing some of the same files; see "Coordination with BI-022".

## Decisions and alternatives

### Bundle each guest entry point with esbuild in a runner build stage

- **Choice: a new build stage.**
  - `runner.Dockerfile` gains a stage `guest-build`, `FROM app`.
  - The stage copies `intake-server/scripts/build-guest.cjs` and runs it as root. `runner.Dockerfile.dockerignore` gains an exception for the script; today it would exclude it.
  - The script uses esbuild's JavaScript API to bundle `guest-main.ts`, `tool-worker.ts`, `credential-main.ts` and `catalog-main.ts`.
  - Output goes to `/app/intake-server/dist/guest/<entry>.mjs`, with external source maps.
  - esbuild settings: `platform: 'node'`, `format: 'esm'`, `target: 'node' + process.versions.node`. The target comes from the Node that runs the build, which is the image's own pinned Node; the image has no `.node-version`.
  - The `runner` stage copies `dist/guest` in read-only (root-owned, as `src` is).
  - Every guest launch runs `node --enable-source-maps dist/guest/<entry>.mjs`.
- **Workspace packages are bundled; third-party packages stay external.**
  - **Workspace packages.** `@invimport/contracts`, `@invimport/media-decoder` and their subpaths export TypeScript source (`contracts/package.json` `exports` → `./src/*.ts`). Left external, they would make Node load `.ts` at run time; that only works today because Node 24 strips types. So the script bundles every `@invimport/*` import.
  - **Third-party packages.** A small esbuild plugin marks every other bare specifier external. This keeps native modules (`@napi-rs/canvas`, `sharp`) and package-relative assets out of the bundle. The probe that inlined every package broke on `ajv-formats`' relative requires.
  - **Where external packages resolve.** Externals resolve from `intake-server/dist/guest`, so from `intake-server`'s own `node_modules`, not from the workspace package that imported them. Under pnpm, `@sinclair/typebox`, `ajv` and `jsonc-parser` (imported by the bundled contracts) resolve from `contracts` but not from `intake-server`. So:
    - those packages become direct `intake-server` dependencies, at the versions `contracts` locks;
    - the build script asks esbuild to resolve every external import from `dist/guest`, and fails the build on any that doesn't resolve.

    A dependency added to a workspace package later therefore fails the image build, not a turn.
  - **No source left in the output.** `#/*` subpath imports and relative imports are always bundled, never marked external. After the build, the script reads the metafile and fails if any output still imports a `.ts`, `.mts` or `.tsx` path.
  - **Image check.** The smoke script runs each entry point in the built image under `node --no-experimental-strip-types` (see "Verification strategy"), so any remaining `.ts` load fails the check.
- **The dependency.** `esbuild` becomes a direct `intake-server` dependency at the version `tsx` 4.23.15 already pulls in (0.28.2). It is a runtime dependency because the app image installs with `--prod`. The lockfile gains no new package.
- **Alternatives rejected.**
  - **Build in `app.Dockerfile`.** It would put guest bundles in the host app image and change the host build for a guest-only concern.
  - **Build on the Mac and copy the output in.** It would make the image depend on a host build step, and the runner digest could not see the output's inputs.
  - **`tsc` emit and Node type stripping.** Rejected in the proposal.
- **Accepted trade-off.** The guest no longer runs the exact files in `src`. Source maps keep stack traces readable. The process-tier VM tests run on the bundles, so a bundling fault fails those tests, not a live turn.

### The test-only image stages follow the bundles

- **`controlled-lifecycle`** replaces `tool-worker.ts` with a fixture worker today. The fixture imports `./frames.ts`, so it can't be copied over a bundle. `controlled-lifecycle` gets a build stage of its own:
  - It is `FROM guest-build`.
  - It copies the fixture to `src/agents/shared-vm/vm-lifecycle-worker.mjs`, beside `frames.ts`, where its `./frames.ts` import resolves as it does today. The runner dockerignore already admits the fixture.
  - It runs `build-guest.cjs --entry` on that path.
  - It copies the bundle over `dist/guest/tool-worker.mjs` in the `controlled-lifecycle` target.
  - It also keeps today's replacement of `src/agents/shared-vm/tool-worker.ts` with the fixture, so an old launcher on the new target still runs the fixture. Rows O2 and O3 of the qualification matrix cover it.

  The personal target never contains the fixture. The fixture is checked the way it is used: through the cancellation qualification in `tooling/deployment/README.md` (`tests/dispatch/smoke.sh` with `INTAKE_TEST_VM_LIFECYCLE=controlled`), not by a bare import, because it starts a socket server and waits for a peer.
- **`controlled-provider`** only sets provider executables and needs no change.
- **Fixture launch commands.** `tooling/deployment/tests/test_tool_turn.py` and the dispatch smoke scripts match the launch command, so they change with it. Smoke scripts that run tests through `tsx` inside the image keep doing so, because they run test files, not the guest.

### Keep the database layer out of the guest's imports

- **The import path.**
  - `native-turn.ts` imports runtime helpers from `agents/session/session-runner.ts`, which pulls in the database layer (59 of the worker graph's 165 files import `drizzle-orm` or `pg`).
  - The helpers that the guest's turn code needs at runtime move to a new `agents/session/turn-runtime.ts`, which imports no database code.
  - `session-runner.ts` re-exports nothing new. Its own callers import the moved helpers from the new module, and the guest imports only the new module.
  - The implementer lists the exact helpers from the bundle's metafile and records them in `notes.md`.
- **Type-only imports stay.** `import type { SessionDriverContext }` is erased, so `tool-worker.ts`'s type import from `session-runner.ts` costs nothing at runtime.
- **The guard.** A test bundles each guest entry with esbuild's metafile. It fails if any bundle imports `drizzle-orm`, `pg`, `#/db/*`, or any other path on a short deny-list kept in the test.
- **Alternative rejected: esbuild tree-shaking.** It cannot drop these imports, because the code it keeps still calls them. The probe bundle still imported `pg` and `drizzle-orm` by name.

### Runner digest

`tooling/dev/runner-digest.cjs` follows the stages a runner build runs and their `COPY` sources. The new `guest-build` stage and its script copy are therefore digest inputs without new code, once the dockerignore admits the script. A case in `tooling/tests/dev-runner-digest.test.cjs` asserts that changing `build-guest.cjs` changes the digest, and that a runner image from before the change is refreshed. The esbuild version is covered through the lockfile the app stage already copies.

### Coordination with BI-022

- **Overlapping files.** BI-022 (`agent-stage-inputs-outputs`) is being worked on in another session. Its later PRs change `native-turn.ts`, `session-runner.ts`, `tool-worker.ts`, the relay and the coordinator. Its open PR-I2 touches none of the files this change edits.
- **How this change limits conflicts.**
  - **Only small edits to BI-022's files.** In `native-turn.ts` and `tool-worker.ts`, this change only adds imports and changes import paths.
  - **The module split is a pure move**, made in its own commit so a rebase can redo it mechanically.
  - **In the relay**, this change only switches launch commands.
  - **In the coordinator**, this change only adds four log lines.
- **Merge order.** Whichever change lands second rebases. Before each PR here, the implementer checks BI-022's open PRs for these files and records the result in `notes.md`.

## State, authority and failure behavior

- **No new state.** The bundles and the import split add no stored or persisted state, and change no contract or database.
- **No change to authority.** Each guest runs the same code with the same mounts, credentials and policy reads as today.
- **Failures.** A bundle that can't load fails the guest before it greets, the same way a broken `tsx` load does today. The build's resolution and TypeScript checks and the smoke script catch this before merge.

## Verification strategy

| Outcome or risk | Check | Boundary it establishes |
| --- | --- | --- |
| Every bundle loads without TypeScript and resolves its packages | `build-guest.cjs` fails the build if any external import does not resolve from `dist/guest`, or if any output imports a TypeScript path. The smoke script below runs every entry point with `--no-experimental-strip-types`. | The real image's module resolution. |
| Real guest paths on the bundles | The qualification matrix below. Every row is required; each selects its cases by name and fails if a selected case does not run, and every step has a time limit and teardown. | The launch commands and every entry point on the real image. |
| No database layer in the guest | Bundle import guard test (esbuild metafile, deny-list) | Static import graph of each entry point. |
| Moved helpers behave the same | Existing session runner and native-turn unit tests, unchanged | Behaviour preserved by the move. |
| Launch commands | `test_tool_turn.py` updated | Launcher arguments. |
| Digest covers the build | `tooling/tests/dev-runner-digest.test.cjs` | Image refresh on build-input change. |
| Latency saved | Manual VM evidence on each PR, for several turns per route, before and after. The measure is on the coordinator's clock: from a turn attempt starting to look for a connection (`vm_turn_acquiring`) to its provider admission (`vm_turn_admitted`). Each `runTurn` invocation gets its own sample ID, because the turn's identity counter is restored on requeue; a retried turn is a new sample, and an attempt with no admission is reported as a miss, not paired. `vm_turn_admitted` is logged once, at the point the startup gate already admits the provider: its first validated provider frame, which for Claude with a non-default effort is the `sentEffort` frame before the session frame. It is logged only for that admission, never for a gate release caused by failure, timeout or cleanup, and carries the sample ID, route, the peer it ran on, and whether that connection was started for the attempt or already idle. The cold start's share is also on the coordinator's clock: `vm_guest_go` when `startGuest` writes `go`, and `vm_guest_greeted` at the validated greeting, keyed by the offer's peer and labelled with whether a turn or a probe asked for it. A turn's cold-start time is the pair whose peer matches its admission; probe-started guests are excluded. Unit regressions cover a failed acquisition, a retry and a probe in between, and an effort frame before the session frame. The harness is a live run through `pnpm dev`; the fake-Lima process tests are regressions only. | Real VM; attached to the PR, not committed. |

### Qualification matrix (PR-1, rerun in PR-2)

`tooling/deployment/tests/guest-bundle-smoke.sh` runs the offline rows; it builds and loads `controlled-provider` and `controlled-lifecycle` itself, because `pnpm vm:setup` builds only `personal`. The live rows run on the personal image with linked accounts and go on the PR. In every row, **expected command** is checked with `docker inspect` on each container the guest started: `.Image` and the full command line. "Bundle" means `node --no-experimental-strip-types --enable-source-maps dist/guest/<entry>.mjs` with no `--import tsx`; "tsx" means today's `node --import tsx src/…`.

| Row | Image | Launcher (relay and `tool-turn.sh` from the same checkout) | Relay settings | Cases, selected by name | Expected command |
| --- | --- | --- | --- | --- | --- |
| O1 | `controlled-provider`, labelled | New | Plain route, controlled provider | `shared-vm.test.ts` `claude` and `codex` cases, with `INTAKE_VM_PAIR` | Bundle (supervisor) |
| O2 | `controlled-lifecycle`, labelled | New | Tool route, controlled provider | `shared-vm-cancellation.test.ts`, with `INTAKE_TEST_VM_LIFECYCLE=controlled` | Bundle (worker fixture, supervisor, egress image) |
| O3 | `controlled-lifecycle`, labelled | Old (checkout before PR-1) | Same as O2 | Same as O2 | tsx (worker fixture at its source path, supervisor) |
| O4 | `controlled-provider` with the label removed | New | Same as O1 | Same as O1 | tsx |
| O5 | `controlled-provider`, labelled | New `tool-turn.sh`, driven directly | — | Retag between inspect and launch; then retag and prune before the first create | Every container's `.Image` is the original ID after a retag alone, the replacement ID after the prune |
| O6 | `controlled-provider`, labelled | New `personal-claude.sh` and `personal-codex.sh` | — | `credential-main` status and `catalog-main` catalogue against fixture stores | Bundle |
| L1 | `personal` | New | One paired plain relay per case, with `INTAKE_VM_CLAUDE_SUBSCRIPTION=1` or `INTAKE_VM_CODEX_SUBSCRIPTION=1`, `INTAKE_VM_BUILTIN_TOOLS` unset, the test's pairing directory and coordinator port | `shared-vm.test.ts` `personal-subscription` (with `INTAKE_TEST_LIVE_CLAUDE=personal-subscription`) and `chatgpt-subscription` (with `INTAKE_TEST_LIVE_CODEX=chatgpt-subscription`) | Bundle (supervisor) |
| L2 | `personal` | New | As `live-tools.sh` sets up, once per provider | `live-tools.sh` tool cases, Claude and Codex | Bundle (worker and supervisor) |

A completed native tool turn is not attempted offline: tool-route admission needs subscription state the controlled provider can't satisfy. L2 is the production worker's proof.

## Migration, rollout and recovery

- **No data migration.** The change touches no database, contract version or persisted guest state.
- **Rollout.** Rollout is the runner image refresh `pnpm dev` already does when the digest changes, plus restarting `pnpm dev`.
- **Launcher and image in either order (PR-1).** A relay or provider service script can be restarted from a new checkout before the new runner is loaded, or rolled back after it. Both orders keep working:
  - **New launcher, old image.** The runner image gets a label, `org.invimport.guest-format=bundle-1`. Each launcher (`tool-turn.sh`, `relay.mjs` `guestArgs`, `personal-claude.sh`, `personal-codex.sh`) resolves the tag once, with one `docker image inspect` that returns the image ID and the label together, and starts every container of the set by that image ID. A retag between the inspect and the launch therefore can't mix images, or pair the bundle command with an image that lacks the bundles. If `vm:setup` prunes that image before the first container is created, the first `docker run` reports the image missing; the launcher then re-inspects the tag once and launches by the new ID. Any other failure, or a second miss, fails the guest as today. Without the label, it launches through `tsx` as today. Matrix row O5 checks this.
  - **Old launcher, new image.** The image still contains `src`, `tsx` and the workspace packages, because it is built `FROM` the app stage. An old launcher's `node --import tsx src/…` therefore still runs.
  - **Removal.** The `tsx` fallback is removed once no supported image lacks the label. This change does not remove it; task 3 records the follow-up.
  - **Tests.** `test_tool_turn.py` covers both branches of the label check. Matrix rows O3, O4 and O5 cover old launcher on new image, new launcher on unlabelled image, and the retag and prune races.
- **Rollback.** Reverting PR-1 restores the `tsx` launches, and the image refresh follows the digest. Reverting PR-2 restores the imports.
- **Observability.**
  - **Coordinator events.** The coordinator logs `vm_turn_acquiring` and `vm_turn_admitted` with a per-attempt sample ID, and `vm_guest_go` and `vm_guest_greeted` with the offer's peer and who asked for it (PR-1).

## Risks and open decisions

- **Bundling surprises.** A dynamic import or path-relative read added later to the guest graph could break in the bundle. The build's resolution check and the smoke script catch it before merge.
- **BI-022 conflicts.** See "Coordination with BI-022". The cost is a rebase, not a design conflict.
- **Prepared guests deferred.** Container and Node start-up stay on the turn's path. `prepared-vm-guests` (BI-036) owns that, with the findings its draft still has to resolve.
