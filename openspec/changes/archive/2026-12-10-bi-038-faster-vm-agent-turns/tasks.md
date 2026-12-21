# Implementation and delivery tasks

## Plan context

- **Planning artifacts.** The [proposal](proposal.md) states the problem, the measurements and the reuse assessment, and recommends:

  - esbuild bundles;
  - moving the database layer out of the guest's imports;
  - no Ajv standalone code.

  The [design](design.md) records the decisions and the checks. The change has no spec delta, because guest behaviour doesn't change.
- **Change name and item.** The change is `bi-038-faster-vm-agent-turns`; every branch and commit/PR subject includes it. It delivers [BI-038](./), and the index owns that item's metadata.
- **Scope.** This change delivers prebuilt guest code (option 1). Prepared guests (option 2) moved to `bi-036-prepared-vm-guests` (BI-036), which is planned only when it is picked up, after this change's measurements.
- **Before each implementation PR:**
  - Read the shared, intake-server and any touched application code guidelines.
  - Check BI-022's open PRs for the files it touches, and record the result in `notes.md` (design "Coordination with BI-022").

## Completion and commit ordering

- Complete and verify a checkbox action, then check it before committing the work it covers. Stage the `tasks.md` update in the same commit.
- Keep incomplete actions, and parents with unfinished subtasks, unchecked.
- Review, publication, CI and merge actions stay pending until they happen.
- The final sync-and-archive PR may check lines whose actions were done but left unticked.

## Task map and dependencies

| Task                                 | Type                               | Prerequisites | Acceptance                                                                                                                                      |
| ------------------------------------ | ---------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Guest bundles in the runner image | Build, tooling, deployment scripts | None          | Proposal scope "Prebuilt guest code"; design "Bundle each guest entry point…", "The test-only image stages follow the bundles", "Runner digest" |
| 2. No database layer in the guest    | Intake server refactor, guard test | 1             | Design "Keep the database layer out of the guest's imports"                                                                                     |
| 3. Archive                           | Lifecycle                          | 1–2 merged    | Archived change                                                                                                                                 |

## PR delivery map

| Bundle | Outcome and included work                  | Task/checklist coverage | Why this boundary is sensible                                                                                                                                                           | Prerequisites and merge order | Base, branch and subject                                                                                                             | Verification and merge gates                                                                 |
| ------ | ------------------------------------------ | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| PR-0   | This plan and BI-038                       | Planning                | Review the plan before code                                                                                                                                                             | None                          | `main` ← `docs/faster-vm-agent-turns`; `docs(faster-vm-agent-turns): plan faster VM agent turns`                                     | `openspec validate --strict`, Markdown lint, plan review rounds, CI                          |
| PR-1   | Guests run prebuilt bundles                | 1                       | One build-and-launch change. Its only BI-022 TypeScript is four timing events and connection-scoped start attribution in `coordinator.ts`, so the overlap check in 1.1 covers that file | PR-0                          | `main` ← `feat/faster-vm-agent-turns-bundles`; `feat(faster-vm-agent-turns): run the guest from prebuilt bundles`                    | Deployment and dev tests, process tier on a rebuilt runner, VM timings on the PR, review, CI |
| PR-2   | The guest stops loading the database layer | 2                       | A pure move in BI-022's files, kept apart so a rebase on either side stays mechanical                                                                                                   | PR-1                          | `main` ← `refactor/faster-vm-agent-turns-guest-imports`; `refactor(faster-vm-agent-turns): keep the database layer out of the guest` | Intake unit tests, guard test, process tier, VM timings on the PR, review, CI                |
| PR-Z   | Archive the change                         | 3                       | Closes the change once its delivered work has merged                                                                                                                                    | Every other bundle merged     | `main` ← `docs/faster-vm-agent-turns-archive`; `docs(faster-vm-agent-turns): sync specs and archive`                                 | Strict validation, no unchecked box in the archived `tasks.md`, review, CI                   |

## 1. Guest bundles in the runner image

- **PR delivery:** PR-1.

- **Outcome:** every guest entry point runs from an esbuild bundle built into the runner image, so no turn or guest service loads TypeScript through `tsx`.

- **Scope and approach:**
  - **Dependencies.** Add `esbuild` 0.28.2 as a direct `intake-server` dependency, at the version `tsx` already locks. Also add `@sinclair/typebox`, `ajv` and `jsonc-parser` at the versions `contracts` locks, because inlined contracts code resolves them from `intake-server`; the build script resolves each by name so `pnpm lint:unused` sees them used.
  - **Build script.** Add `intake-server/scripts/build-guest.cjs`. It bundles `guest-main`, `tool-worker`, `credential-main` and `catalog-main` to `dist/guest/*.mjs` with source maps, and writes a metafile beside them. It bundles `@invimport/*` packages, keeps third-party packages external, and targets the running Node's version. It fails the build if any external import doesn't resolve from `dist/guest`, keeps `#/*` and relative imports bundled, and fails if any output imports a TypeScript path. It takes an `--entry` option, which the `controlled-lifecycle` build stage uses to bundle the lifecycle fixture after copying it beside `frames.ts` (design "The test-only image stages follow the bundles").
  - **Image.** Add the `guest-build` stage to `runner.Dockerfile`, and copy `dist/guest` into `runner`. `controlled-lifecycle` copies its bundled fixture over `dist/guest/tool-worker.mjs`.
  - **Qualification.** Document the design's qualification matrix rows (O1–O3, L1–L3) in `tooling/deployment/README.md`, including L1's relay settings, and how to read each row's `guest_launch` lines. Each row runs in its own environment, clearing the route, tools, lifecycle, status-forwarding (`INTAKE_VM_STATUS_FORWARDING`, which L3 needs at its default of on) and live-test variables first (design "Qualification matrix").
  - **Timing.** In the coordinator, add `vm_guest_go` where `startGuest` writes `go` and `vm_guest_greeted` at the validated greeting, keyed by a coordinator-local launch ID (with the offer's peer for troubleshooting), and add `vm_turn_acquiring` where a turn starts looking for a connection and `vm_turn_admitted` at provider admission, with a per-attempt sample ID, each event carrying a monotonic `at_ms`; `vm_turn_admitted` is logged once where the startup gate admits the provider (its first validated provider frame, the effort frame included), never for a failure, timeout or cleanup release, with the route, the peer, whether it was already idle when acquisition began, and who started it (this attempt, another attempt, a probe, or an older relay). `vm_guest_go` and `vm_guest_greeted` say whether a turn or a probe asked for the guest. Unit regressions cover a failed acquisition, a retry and a probe in between, an effort frame before the session frame, and a turn claiming a probe-started peer after waiting for its greeting.
  - **Launch commands.** Change the launches in `tool-turn.sh`, `relay.mjs` `guestArgs`, `personal-claude.sh`, `personal-codex.sh` and the runner `CMD` to `node --no-experimental-strip-types --enable-source-maps dist/guest/<entry>.mjs`. Launcher and image come from the same version (design "Launcher and image from the same version"); document the matched-version rules for unmanaged VMs and standalone launchers in the deployment README. The unmanaged stale-image warning already names `pnpm vm:setup`; check that, without changing it.
  - **Launch log.** Keep the `guest_launch` line `relay.mjs` already writes (its `run_id` and `lane_port`, and its `relay-turns.test.cjs` assertion). On the plain route add `role: supervisor`, the image reference and the argument list; on a tool route mark it `role: dispatch` with no container command. `tool-turn.sh` and the two provider scripts write the same shape before each container start, with role, image reference and argument list, `tool-turn.sh` using the run ID the relay passed it. Tests check tool-turn container commands from those records joined by `run_id`, never from a dispatch record. Every record is one JSON line on stderr only, built from the argument array passed to `docker run`; `test_tool_turn.py` checks that stdout carries nothing but the guest's bytes and that cleanup still removes the exact `worker_id`. The VM-side launchers serialize with shell built-ins and `sed` only, and their tests run with a `PATH` limited to a stock VM's tools, including an argument with quotes, a backslash and a newline. The fake `docker` gets an absolute interpreter path from the harness instead of `python3` on `PATH`, and each record is compared with the argument list the fake captured.
  - **Greeting fixture.** Change `held-guest-main.sh` to hold on `dist/guest/guest-main.mjs` instead of the source path.
  - **Relay wait in `live-tools.sh`.** Its cleanup signals its relay but doesn't wait for it. Wait for the relay to exit after the signal, for up to 90 s, which covers `relay.mjs`'s own teardown (a guest-exit timer of up to 60 s already armed before the signal, then 10 s for removal), within L2's 30-minute deadline; fail the run if it hasn't exited, so the next L2 case can't start beside it.
  - **Plain relay arguments.** Add a `relay-turns.test.cjs` case for the plain relay's argument list: bundle command and both flags.
  - **Image default.** After the build, assert the runner's `Config.Cmd` (`docker image inspect`) is the exact bundle command with both Node flags, since the matrix's launches all pass an explicit command.
  - **Tests.** Update `test_tool_turn.py`, `test_operator_key.py` and the dispatch smoke matchers to expect the bundle launch, including the flag and the `guest_launch` line.
  - **Docs.** Document the bundles in `tooling/deployment/README.md` and `intake-server/src/agents/ARCHITECTURE.md`.

- **Prerequisites:** None.

- **Acceptance:** design "Bundle each guest entry point with esbuild…", "The test-only image stages follow the bundles", "Runner digest", "Launcher and image from the same version". No entry point loads TypeScript, and guest behaviour is unchanged, as the qualification matrix shows.

- **TDD approach.**
  - **RED.** These fail first:
    - the launch-command tests (`test_tool_turn.py`, `test_operator_key.py`);
    - a new runner-digest case (`tooling/tests/dev-runner-digest.test.cjs`: changing `build-guest.cjs` changes the digest);
  - **GREEN.** The build and launch changes make them pass.
  - **Bundle behaviour** is established by the qualification matrix on a rebuilt runner rather than a unit test, because only the real image proves resolution.

- **Verification:**
  - `pnpm test:deployment`
  - `node --test tooling/tests/dev-runner-digest.test.cjs tooling/tests/relay-turns.test.cjs`
  - `pnpm lint:tooling`
  - `pnpm lint:unused`
  - `pnpm typecheck:intake`
  - `pnpm vm:setup` to rebuild the runner, then every row of the design's qualification matrix: O1–O3 through `tests/dispatch/smoke.sh` on the controlled targets (O3 is its four scenario modes), and L1–L3 on the personal image. The fake-Lima process tier runs too, as regressions.
  - A live turn on each of the four subscription routes through `pnpm dev`: Claude and Codex, with `INTAKE_VM_AGENT_TOOLS` on and off.
  - Before and after timings from `vm_turn_acquiring` to `vm_turn_admitted` by sample ID, and `vm_guest_go` to `vm_guest_greeted` for the matching launch ID, for a few turns on each of the four subscription routes (two `pnpm dev` configurations, as in 1.6; PR-1 measured through the L1 and L2 harnesses instead), attached to the PR.

- **Risks and decisions:** a path-relative read or dynamic import in the guest graph would fail only in the bundle. The qualification matrix is the gate. The one eval `Worker` (`claude-store-reader.ts`) takes a source string and is unaffected.

- [x] 1.1 Re-read the shared and intake-server code guidelines and the deployment README. Check BI-022's open PRs for the files above, and record the result in `notes.md`.

- [x] 1.2 RED: update `test_tool_turn.py` to expect the bundle launch, add the runner-digest case for `build-guest.cjs`, and update `test_operator_key.py`. Run each and record the expected failures.

- [x] 1.3 GREEN: deliver the build and launch changes.
  - [x] 1.3.1 Add the esbuild dependency and `scripts/build-guest.cjs`, and confirm `pnpm-lock.yaml` gains no new package.
  - [x] 1.3.2 Add the `guest-build` stage, the `runner` copy and the `controlled-lifecycle` override.
  - [x] 1.3.3 Switch every guest launch command, and update the dispatch smoke matchers.
  - [x] 1.3.4 Add the `vm_guest_go`, `vm_guest_greeted`, `vm_turn_acquiring` and `vm_turn_admitted` events, and measure the baseline with them before the bundles are switched on.

- [x] 1.4 Rebuild the runner with `pnpm vm:setup`. Run every qualification matrix row (O1–O3, L1–L3) under its outer deadline. A failed or timed-out row stops qualification on that VM until the operator has checked by hand that any `pnpm vm:setup` or provisioning script it started has finished, its relays exited and no container it started remains (the long-lived provider services `pnpm vm:setup` provisions are exempt; after a failed L3 they must instead run on the candidate image), removed any leftover, and recorded it on the PR. Record each row's result, with its `guest_launch` lines, for the PR.

- [x] 1.5 Update the deployment README and agents architecture. In the README, cover the matched-version rules, the rule that only one checkout drives a VM at a time (stop the other checkout's relays before refreshing; enforcement is BI-039), the one version-switch order for every switch, in place or across checkouts (drain, stop the relays, refresh or restore the image and provider services, start the matching launchers, confirm one turn), and the "Verify a release or roll back the image pair" section's matching launcher checkout and provider reprovision.

- [x] 1.6 Measure from `vm_turn_acquiring` to `vm_turn_admitted` by sample ID, and `vm_guest_go` to `vm_guest_greeted`, before and after, on the four subscription routes, in two matched `pnpm dev` configurations with `INTAKE_VM_AGENT_TOOLS` on and off (PR-1 measured both revisions through the L1 and L2 harnesses instead, which time the same routes with the same events; `notes.md` records the departure). `none:plain` is not timed. Also run a separately labelled cold-validation probe, before and after: a fresh process on each launch path validating the same manifest, reporting the contracts load and the first `ProcessingInputV6` validation as two separate times. Attach the results to the PR, and record any departure from the design in `notes.md`.

- [x] 1.7 Review PR-1 at its exact head until a round finds nothing blocking, then publish it. Not met: the last round before publication was round 8 on 887a5fad, where the stopping rule ended the loop, and PR-1 was published from 89290ea4. Checked on Mitch's acceptance of the exception in 3.1.
  - [x] 1.7.1 Publish PR-1: #549, opened from 89290ea4 and merged from 27b3b8cc.
  - [x] 1.7.2 Review the unreviewed tail after merge (887a5fad to 27b3b8cc, including the merge of `main`): nothing blocking.

- [x] 1.8 CI green and PR-1 merged.

## 2. No database layer in the guest

- **PR delivery:** PR-2.

- **Outcome:** no guest bundle imports `drizzle-orm`, `pg` or `#/db/*`, and a test keeps it that way.

- **Scope and approach:**
  - **Find the helpers.** Use PR-1's metafile to locate the file edges, and the source imports on each edge to list the runtime helpers taken, on every database edge: `native-turn.ts` → `session-runner.ts`; `guest-turn.ts` → `synthetic-turn.ts` / `synthetic-lead.ts` → `db/authority.ts`; and the same two → `media/inputs.ts` (`decodeMediaInputs`, its canonical encoding and byte-integrity helpers, which move to a database-free `media/` module with validation and bytes unchanged).
  - **Move them** to `agents/session/turn-runtime.ts` (or the nearest database-free owner) in one pure-move commit.
  - **Repoint the importers.** Update the importers on both sides; `session-runner.ts` keeps its database-facing code.
  - **Guard test.** Add `intake-server/tests/guest-bundle-imports.test.ts`. It bundles each guest entry with esbuild's metafile, and fails on emitted `pg` or `drizzle-orm` imports (subpaths included) and on any resolved input under `intake-server/src/db/`.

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
  - Every qualification matrix row on a rebuilt runner whose bundles changed (L3 excepted; see 2.4).
  - Both timing intervals (acquisition to admission by sample ID, and `vm_guest_go` to `vm_guest_greeted`), before and after, attached to the PR.

- **Risks and decisions:** this task edits files BI-022 also edits. Keep the move mechanical and in its own commit, and rebase on whichever BI-022 PR lands first.

- [x] 2.1 Re-read the code guidelines. Check BI-022's open PRs for `native-turn.ts`, `session-runner.ts` and `tool-worker.ts`, and record the result in `notes.md`.

- [x] 2.2 RED: add the guard test and record its failure naming the database packages.

- [x] 2.3 GREEN: move the helpers in one pure-move commit, repoint the importers, and record the moved helper list in `notes.md`.

- [x] 2.4 Run the intake unit tests unchanged, typecheck and the lints. Rebuild the runner, and run every qualification matrix row whose bundles changed. The VM rows ran on ffbbe47f; the review fixes after it were not requalified on the VM. L3 was not rerun: its `credential-main` and `catalog-main` bundles have the same code before and after this task (see `notes.md`).

- [x] 2.5 Measure both timing intervals before and after on the same four routes and two configurations as 1.6, from the events' `at_ms` fields, and attach them to the PR. Label any module-load probe separately. Departure, as in 1.6: measured through the L1 and L2 harnesses, alternating `main`'s and this branch's guest image, not two `pnpm dev` configurations; no module-load probe was run.

- [x] 2.6 Review PR-2 at its exact head until a round finds nothing blocking, then publish it. Not met: the last round before publication was round 3 on 8b11ec51, which found nothing blocking, and PR-2 was published from b702ce6a. Checked on Mitch's acceptance of the exception in 3.1.
  - [x] 2.6.1 Publish PR-2: #555, opened from b702ce6a and merged from f1f8e761.
  - [x] 2.6.2 Review the unreviewed tail after merge (8b11ec51 to f1f8e761, including the merge of `main`): nothing blocking.

- [x] 2.7 CI green and PR-2 merged.

## 3. Archive

- **PR delivery:** PR-Z, the change's final PR.

- **Outcome:** every `tasks.md` box is checked, the change is moved to `openspec/changes/archive/`, and BI-038 is updated.

- **Prerequisites:** tasks 1 and 2 complete; PR-1 and PR-2 merged.

- **Verification:**
  - `openspec validate --strict` on the change
  - No unchecked box left in `tasks.md`

- [x] 3.1 Reconcile `tasks.md` so every box outside this task is checked. Check each unchecked line whose action has already been done, in this PR. Do not check work that has not been done: finish it first, or stop and ask the user how to handle it. Exception: the exact-head gate of 1.7 and 2.6 was missed before publication. On 2026-12-11 Mitch accepted the post-merge review of both tails (1.7.2, 2.6.2) in its place.

- [x] 3.2 Record the final open items in `notes.md`. Link PR-1 and PR-2's timing evidence from `bi-036-prepared-vm-guests` (BI-036), so its planning starts from it, and repoint the links to this change from `bi-036-prepared-vm-guests` (BI-036) `bi-037-automatic-qualification-cleanup` (BI-037) and `bi-039-vm-checkout-ownership` (BI-039) at the archived path.

- [x] 3.3 Run `pnpm openspec:overlap --change bi-038-faster-vm-agent-turns` and confirm no delta is pending. Archive the change, update BI-038's link and status in the index, and check that the index links resolve.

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
- **BI-038 status.** BI-038 moves to In progress with PR-1, and to Done only after PR-2 has merged with its evidence accepted.
- **Final PR.** The sync-and-archive PR closes the change once every other PR has merged.
