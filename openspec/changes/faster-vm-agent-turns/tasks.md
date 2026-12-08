# Implementation and delivery tasks

## Plan context

- **Planning artifacts.** The [proposal](proposal.md) states the problem, the measurements and the reuse assessment, and recommends:
  - esbuild bundles;
  - moving the database layer out of the guest's imports;
  - no Ajv standalone code.

  The [design](design.md) records the decisions and the checks. The change has no spec delta, because guest behaviour doesn't change.
- **Change name and item.** The change is `faster-vm-agent-turns`; every branch and commit/PR subject includes it. It delivers [BI-035](../../../docs/PLANNED_FUNCTIONALITY.md#bi-035--faster-vm-agent-turns), and the index owns that item's metadata.
- **Scope.** This change delivers prebuilt guest code (option 1). Prepared guests (option 2) moved to `prepared-vm-guests` (BI-036), which is planned only when it is picked up, after this change's measurements.
- **Before each implementation PR:**
  - Read the shared, intake-server and any touched application code guidelines.
  - Check BI-022's open PRs for the files it touches, and record the result in `notes.md` (design "Coordination with BI-022").

## Completion and commit ordering

- Complete and verify a checkbox action, then check it before committing the work it covers. Stage the `tasks.md` update in the same commit.
- Keep incomplete actions, and parents with unfinished subtasks, unchecked.
- Review, publication, CI and merge actions stay pending until they happen.
- The final sync-and-archive PR may check lines whose actions were done but left unticked.

## Task map and dependencies

| Task | Type | Prerequisites | Acceptance |
| --- | --- | --- | --- |
| 1. Guest bundles in the runner image | Build, tooling, deployment scripts | None | Proposal scope "Prebuilt guest code"; design "Bundle each guest entry point…", "The test-only image stages follow the bundles", "Runner digest" |
| 2. No database layer in the guest | Intake server refactor, guard test | 1 | Design "Keep the database layer out of the guest's imports" |
| 3. Archive | Lifecycle | 1–2 merged | Archived change |

## PR delivery map

| Bundle | Outcome and included work | Task/checklist coverage | Why this boundary is sensible | Prerequisites and merge order | Base, branch and subject | Verification and merge gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-0 | This plan and BI-035 | Planning | Review the plan before code | None | `interactive-app` ← `docs/faster-vm-agent-turns`; `docs(faster-vm-agent-turns): plan faster VM agent turns` | `openspec validate --strict`, Markdown lint, plan review rounds, CI |
| PR-1 | Guests run prebuilt bundles | 1 | One build-and-launch change. Its only BI-022 TypeScript is four log lines in `coordinator.ts`, so the overlap check in 1.1 covers that file | PR-0 | `interactive-app` ← `feat/faster-vm-agent-turns-bundles`; `feat(faster-vm-agent-turns): run the guest from prebuilt bundles` | Deployment and dev tests, process tier on a rebuilt runner, VM timings on the PR, review, CI |
| PR-2 | The guest stops loading the database layer | 2 | A pure move in BI-022's files, kept apart so a rebase on either side stays mechanical | PR-1 | `interactive-app` ← `refactor/faster-vm-agent-turns-guest-imports`; `refactor(faster-vm-agent-turns): keep the database layer out of the guest` | Intake unit tests, guard test, process tier, VM timings on the PR, review, CI |
| PR-Z | Archive the change | 3 | Closes the change once its delivered work has merged | Every other bundle merged | `interactive-app` ← `docs/faster-vm-agent-turns-archive`; `docs(faster-vm-agent-turns): sync specs and archive` | Strict validation, no unchecked box in the archived `tasks.md`, review, CI |

## 1. Guest bundles in the runner image

- **PR delivery:** PR-1.
- **Outcome:** every guest entry point runs from an esbuild bundle built into the runner image, so no turn or guest service loads TypeScript through `tsx`.
- **Scope and approach:**
  - **Dependencies.** Add `esbuild` 0.28.2 as a direct `intake-server` dependency, at the version `tsx` already locks. Also add `@sinclair/typebox`, `ajv` and `jsonc-parser` at the versions `contracts` locks, because inlined contracts code resolves them from `intake-server`.
  - **Build script.** Add `intake-server/scripts/build-guest.cjs`. It bundles `guest-main`, `tool-worker`, `credential-main` and `catalog-main` to `dist/guest/*.mjs` with source maps, and writes a metafile beside them. It bundles `@invimport/*` packages, keeps third-party packages external, and targets the running Node's version. It fails the build if any external import doesn't resolve from `dist/guest`, keeps `#/*` and relative imports bundled, and fails if any output imports a TypeScript path. It takes an `--entry` option, which the `controlled-lifecycle` build stage uses to bundle the lifecycle fixture after copying it beside `frames.ts` (design "The test-only image stages follow the bundles").
  - **Image.** Add the `guest-build` stage to `runner.Dockerfile`, label the runner `org.invimport.guest-format=bundle-1`, admit the script in `runner.Dockerfile.dockerignore`, and copy `dist/guest` into `runner`. `controlled-lifecycle` copies its bundled fixture over `dist/guest/tool-worker.mjs`.
  - **Smoke script.** Add `tooling/deployment/tests/guest-bundle-smoke.sh`, as the design's verification table describes. It builds and loads `controlled-provider` and `controlled-lifecycle` itself. It runs each entry point as it is used, with `--no-experimental-strip-types`, its own fixture peer or store, a time limit and teardown, and asserts a greeting and finished turn, or the status or catalogue reply. It also runs the new launchers against an image without the bundle label. Each case asserts the command the containers actually ran (the `.mjs` entry and no `tsx` loader on a labelled image, the `tsx` fallback on an unlabelled one). It runs the offline paired cases by name (the `claude` and `codex` plain cases of `shared-vm.test.ts` with `INTAKE_VM_PAIR`, and `shared-vm-cancellation.test.ts` with `INTAKE_TEST_VM_LIFECYCLE=controlled`) and fails if a selected case does not run. It also retags, and retags and prunes, between a launcher's inspect and launch, asserting every container's `.Image`. Live qualification runs separately on the personal image, each case named and required to run: the `personal-subscription` and `chatgpt-subscription` cases of `shared-vm.test.ts` with their `INTAKE_TEST_LIVE_*` opt-ins, and native tool turns through `live-tools.sh` once per provider. On `controlled-lifecycle` it runs the cancellation qualification with both the new and the old launch. Any step that fails or times out fails the script; nothing is skipped.
  - **Timing.** In the coordinator, add `vm_guest_go` where `startGuest` writes `go` and `vm_guest_greeted` at the validated greeting, keyed by the offer's peer, and add `vm_turn_acquiring` where a turn starts looking for a connection and `vm_turn_admitted` at provider admission, with a per-attempt sample ID; `vm_turn_admitted` is logged once where the startup gate admits the provider (its first validated provider frame, the effort frame included), never for a failure, timeout or cleanup release, with the route, the peer and how the connection was got. `vm_guest_go` and `vm_guest_greeted` say whether a turn or a probe asked for the guest. Unit regressions cover a failed acquisition, a retry and a probe in between, and an effort frame before the session frame.
  - **Launch commands.** Change the launches in `tool-turn.sh`, `relay.mjs` `guestArgs`, `personal-claude.sh`, `personal-codex.sh` and the runner `CMD` to `node --enable-source-maps dist/guest/<entry>.mjs`, when the image has the bundle label, and to today's `tsx` launch when it doesn't. Each launcher resolves the image ID and label in one inspect and starts the whole set by that ID (design "Launcher and image in either order").
  - **Tests.** Update `test_tool_turn.py` and the dispatch smoke matchers.
  - **Docs.** Document the bundles in `tooling/deployment/README.md` and `intake-server/src/agents/ARCHITECTURE.md`.
- **Prerequisites:** None.
- **Acceptance:** design "Bundle each guest entry point with esbuild…", "The test-only image stages follow the bundles", "Runner digest". No entry point loads TypeScript, and guest behaviour is unchanged, as the smoke script and the process tier show.
- **TDD approach.**
  - **RED.** These fail first:
    - the launch-command test (`test_tool_turn.py`);
    - a new runner-digest case (`tooling/tests/dev-runner-digest.test.cjs`: changing `build-guest.cjs` changes the digest);
    - the smoke script, run against today's image, which fails its no-TypeScript load.
  - **GREEN.** The build and launch changes make them pass.
  - **Bundle behaviour** is established by the smoke script and the process tier on a rebuilt runner rather than a unit test, because only the real image proves resolution.
- **Verification:**
  - `pnpm test:deployment`
  - `node --test tooling/tests/dev-runner-digest.test.cjs tooling/tests/relay-turns.test.cjs`
  - `pnpm lint:tooling`
  - `pnpm typecheck:intake`
  - `pnpm vm:setup` to rebuild the runner, then `guest-bundle-smoke.sh`, which is the real-image check. The `controlled-lifecycle` target also runs the cancellation qualification (`tests/dispatch/smoke.sh` with `INTAKE_TEST_VM_LIFECYCLE=controlled`). The process tier's shared-VM tests (`tests/process/shared-vm*.test.ts`) run too, as regressions.
  - A live turn on each route through `pnpm dev`.
  - Before and after timings from `vm_turn_acquiring` to `vm_turn_admitted` by sample ID, and `vm_guest_go` to `vm_guest_greeted` for the matching peer, for a few turns per route, attached to the PR.
- **Risks and decisions:** a path-relative read or dynamic import in the guest graph would fail only in the bundle. The smoke script is the gate. The one eval `Worker` (`claude-store-reader.ts`) takes a source string and is unaffected.

- [ ] 1.1 Re-read the shared and intake-server code guidelines and the deployment README. Check BI-022's open PRs for the files above, and record the result in `notes.md`.
- [ ] 1.2 RED: update `test_tool_turn.py` to expect the bundle launch, add the runner-digest case for `build-guest.cjs`, and write `guest-bundle-smoke.sh`. Run each and record the expected failures.
- [ ] 1.3 GREEN: deliver the build and launch changes.
  - [ ] 1.3.1 Add the esbuild dependency and `scripts/build-guest.cjs`, and confirm `pnpm-lock.yaml` gains no new package.
  - [ ] 1.3.2 Add the `guest-build` stage, the dockerignore exception, the `runner` copy and the `controlled-lifecycle` override.
  - [ ] 1.3.3 Switch every guest launch command, and update the dispatch smoke matchers.
  - [ ] 1.3.4 Add the `vm_guest_go`, `vm_guest_greeted`, `vm_turn_acquiring` and `vm_turn_admitted` events, and measure the baseline with them before the bundles are switched on.
- [ ] 1.4 Rebuild the runner with `pnpm vm:setup`. Run `guest-bundle-smoke.sh`, the process tier's shared-VM tests and a live turn per route on it, and record the results for the PR.
- [ ] 1.5 Update the deployment README and agents architecture.
- [ ] 1.6 Measure from `vm_turn_acquiring` to `vm_turn_admitted` by sample ID, and `vm_guest_go` to `vm_guest_greeted`, before and after, for each route. Attach the results to the PR, and record any departure from the design in `notes.md`.
- [ ] 1.7 Review PR-1 at its exact head until a round finds nothing blocking, then publish it.
- [ ] 1.8 CI green and PR-1 merged.

## 2. No database layer in the guest

- **PR delivery:** PR-2.
- **Outcome:** no guest bundle imports `drizzle-orm`, `pg` or `#/db/*`, and a test keeps it that way.
- **Scope and approach:**
  - **Find the helpers.** List, from PR-1's metafile, the runtime helpers `native-turn.ts` and its imports take from `agents/session/session-runner.ts` and other modules that reach the database layer.
  - **Move them** to `agents/session/turn-runtime.ts` (or the nearest database-free owner) in one pure-move commit.
  - **Repoint the importers.** Update the importers on both sides; `session-runner.ts` keeps its database-facing code.
  - **Guard test.** Add `intake-server/tests/guest-bundle-imports.test.ts`. It bundles each guest entry with esbuild's metafile and fails on the deny-list.
- **Prerequisites:** task 1, for the build script and metafile.
- **Acceptance:** design "Keep the database layer out of the guest's imports".
- **TDD approach.**
  - **RED.** The guard test is written first and fails on today's graph, naming `pg` and `drizzle-orm`.
  - **GREEN.** The move makes it pass.
  - **No behaviour change.** The existing session runner and native-turn tests are the characterization coverage, and they must pass unchanged.
- **Verification:**
  - `pnpm --filter @invimport/intake-server test`
  - `pnpm typecheck:intake`
  - `pnpm lint:readability`
  - `pnpm lint:unused`
  - `guest-bundle-smoke.sh` and the process tier's shared-VM tests on a rebuilt runner.
  - The guest's module load time before and after, attached to the PR.
- **Risks and decisions:** this task edits files BI-022 also edits. Keep the move mechanical and in its own commit, and rebase on whichever BI-022 PR lands first.

- [ ] 2.1 Re-read the code guidelines. Check BI-022's open PRs for `native-turn.ts`, `session-runner.ts` and `tool-worker.ts`, and record the result in `notes.md`.
- [ ] 2.2 RED: add the guard test and record its failure naming the database packages.
- [ ] 2.3 GREEN: move the helpers in one pure-move commit, repoint the importers, and record the moved helper list in `notes.md`.
- [ ] 2.4 Run the intake unit tests unchanged, typecheck and the lints. Rebuild the runner, and run `guest-bundle-smoke.sh` and the process tier's shared-VM tests.
- [ ] 2.5 Measure module load in the image before and after, and attach the result to the PR.
- [ ] 2.6 Review PR-2 at its exact head until a round finds nothing blocking, then publish it.
- [ ] 2.7 CI green and PR-2 merged.

## 3. Archive

- **PR delivery:** PR-Z, the change's final PR.
- **Outcome:** every `tasks.md` box is checked, the change is moved to `openspec/changes/archive/`, and BI-035 is updated.
- **Prerequisites:** tasks 1 and 2 complete; PR-1 and PR-2 merged.
- **Verification:**
  - `openspec validate --strict` on the change
  - No unchecked box left in `tasks.md`

- [ ] 3.1 Reconcile `tasks.md` so every box outside this task is checked. Check each unchecked line whose action has already been done, in this PR. Do not check work that has not been done: finish it first, or stop and ask the user how to handle it.
- [ ] 3.2 Record the final open items in `notes.md`. Add a backlog item to remove the launchers' `tsx` fallback once no supported image lacks the bundle label. Link PR-1 and PR-2's timing evidence from `prepared-vm-guests` (BI-036), so its planning starts from it, and repoint its links to this change at the archived path.
- [ ] 3.3 Run `pnpm openspec:overlap --change faster-vm-agent-turns` and confirm no delta is pending. Archive the change, update BI-035's link and status in the index, and check that the index links resolve.

## Delivery evidence and lifecycle follow-up

- **Each PR's description records:**
  - the reviewed commit;
  - check results;
  - VM timings.

  Evidence is attached to the description (collapsed when there are three or more items), not committed.
- **Before publication:**
  - Update the owning docs and `notes.md`.
  - Run review rounds at the exact head until none finds a blocking issue.
  - Run CI.
- **BI-035 status.** BI-035 moves to In progress with PR-1, and to Done only after PR-2 has merged with its evidence accepted.
- **Final PR.** The sync-and-archive PR closes the change once every other PR has merged.
