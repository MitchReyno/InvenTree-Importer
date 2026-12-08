# Implementation and delivery tasks

## Plan context

- **Planning artifacts.** The [proposal](proposal.md) states the problem, the measurements and the reuse assessment, and recommends:
  - esbuild bundles;
  - moving the database layer out of the guest's imports;
  - prepared connections owned by the coordinator;
  - no Ajv standalone code.

  The [design](design.md) records the decisions, the prepared-guest state table and the checks. The [spec delta](specs/shared-vm-execution/spec.md) modifies "Relays start guests only on demand".
- **Change name and item.** The change is `faster-vm-agent-turns`; every branch and commit/PR subject includes it. It delivers [BI-035](../../../docs/PLANNED_FUNCTIONALITY.md#bi-035--faster-vm-agent-turns), and the index owns that item's metadata.
- **Order.** Option 1 (prebuilt guest code, tasks 1 and 2) is delivered before option 2 (prepared guests, tasks 3 and 4), as the operator asked.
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
| 3. Validators warmed before the guest greets | Intake server, contracts | 2 | Spec "Credential changed while prepared"; design "The coordinator keeps one prepared connection per tool route" (readiness and validators) |
| 4. Prepared connections in the coordinator | Intake server (coordinator), tooling settings, docs | 3 | Spec delta, all scenarios; design state table, failures, capacity and memory |
| 5. Sync specs and archive | Lifecycle | 1–4 merged | Archived change, synced spec |

## PR delivery map

| Bundle | Outcome and included work | Task/checklist coverage | Why this boundary is sensible | Prerequisites and merge order | Base, branch and subject | Verification and merge gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-0 | This plan and BI-035 | Planning | Review the plan before code | None | `interactive-app` ← `docs/faster-vm-agent-turns`; `docs(faster-vm-agent-turns): plan faster VM agent turns` | `openspec validate --strict`, Markdown lint, plan review rounds, CI |
| PR-1 | Guests run prebuilt bundles | 1 | One build-and-launch change. Its only BI-022 TypeScript is two log lines in `coordinator.ts`, so the overlap check in 1.1 covers that file | PR-0 | `interactive-app` ← `feat/faster-vm-agent-turns-bundles`; `feat(faster-vm-agent-turns): run the guest from prebuilt bundles` | Deployment and dev tests, process tier on a rebuilt runner, VM timings on the PR, review, CI |
| PR-2 | The guest stops loading the database layer | 2 | A pure move in BI-022's files, kept apart so a rebase on either side stays mechanical | PR-1 | `interactive-app` ← `refactor/faster-vm-agent-turns-guest-imports`; `refactor(faster-vm-agent-turns): keep the database layer out of the guest` | Intake unit tests, guard test, process tier, VM timings on the PR, review, CI |
| PR-3 | A prepared connection per tool route | 3, 4 | The validator warm-up is what makes a prepared connection worth keeping, and the spec change lands with the coordinator change | PR-2 | `interactive-app` ← `feat/faster-vm-agent-turns-prepared-guests`; `feat(faster-vm-agent-turns): keep a prepared guest per tool route` | Offer, bridge, capacity and sequence tests, guest warm-up tests, smoke script, live runs with prepared connections on and off, memory-under-load, cleanup and latency evidence on the PR, review, CI |
| PR-Z | Sync the delta spec into the main specs and archive the change | 5 | Closes the change once its delivered work has merged | Every other bundle merged | `interactive-app` ← `docs/faster-vm-agent-turns-archive`; `docs(faster-vm-agent-turns): sync specs and archive` | Overlap check, strict validation, no unchecked box in the archived `tasks.md`, review, CI |

## 1. Guest bundles in the runner image

- **PR delivery:** PR-1.
- **Outcome:** every guest entry point runs from an esbuild bundle built into the runner image, so no turn or guest service loads TypeScript through `tsx`.
- **Scope and approach:**
  - **Dependencies.** Add `esbuild` 0.28.2 as a direct `intake-server` dependency, at the version `tsx` already locks. Also add `@sinclair/typebox`, `ajv` and `jsonc-parser` at the versions `contracts` locks, because inlined contracts code resolves them from `intake-server`.
  - **Build script.** Add `intake-server/scripts/build-guest.cjs`. It bundles `guest-main`, `tool-worker`, `credential-main` and `catalog-main` to `dist/guest/*.mjs` with source maps, and writes a metafile beside them. It bundles `@invimport/*` packages, keeps third-party packages external, and targets the running Node's version. It fails the build if any external import doesn't resolve from `dist/guest`, keeps `#/*` and relative imports bundled, and fails if any output imports a TypeScript path. It takes an `--entry` option, which the `controlled-lifecycle` build stage uses to bundle the lifecycle fixture after copying it beside `frames.ts` (design "The test-only image stages follow the bundles").
  - **Image.** Add the `guest-build` stage to `runner.Dockerfile`, label the runner `org.invimport.guest-format=bundle-1`, admit the script in `runner.Dockerfile.dockerignore`, and copy `dist/guest` into `runner`. `controlled-lifecycle` copies its bundled fixture over `dist/guest/tool-worker.mjs`.
  - **Smoke script.** Add `tooling/deployment/tests/guest-bundle-smoke.sh`, as the design's verification table describes. It builds and loads `controlled-provider` and `controlled-lifecycle` itself. It runs each entry point as it is used, with `--no-experimental-strip-types`, its own fixture peer or store, a time limit and teardown, and asserts a greeting and finished turn, or the status or catalogue reply. It also runs the new launchers against an image without the bundle label. Any step that fails or times out fails the script; nothing is skipped.
  - **Timing.** In the coordinator, add `vm_guest_go` where `startGuest` writes `go` and `vm_guest_greeted` at the validated greeting, keyed by the offer's peer, and add `vm_turn_acquiring` where a turn starts looking for a connection and `vm_turn_admitted` at provider admission, both with the turn ID; `vm_turn_admitted` also says how the connection was got. Probes log neither.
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
  - Before and after timings from `vm_turn_acquiring` to `vm_turn_admitted` by turn ID, and `vm_guest_go` to `vm_guest_greeted`, for a few turns per route, attached to the PR.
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
- [ ] 1.6 Measure from `vm_turn_acquiring` to `vm_turn_admitted` by turn ID, and `vm_guest_go` to `vm_guest_greeted`, before and after, for each route. Attach the results to the PR, and record any departure from the design in `notes.md`.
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

## 3. Validators warmed before the guest greets

- **PR delivery:** PR-3.
- **Outcome:** a guest compiles the contract validators it uses before it listens or greets, so a prepared connection, and any guest, reaches its turn with them compiled. A long-idle guest still reads its credential only after its manifest.
- **Scope and approach:**
  - Add `warmContracts(names)` to `@invimport/contracts`, using the existing compile-and-cache path.
  - `tool-worker.ts` calls it before it listens on its socket.
  - `guest-main.ts` calls it before it sends its greeting.
  - Each passes the names it validates.
- **Prerequisites:** task 2.
- **Acceptance:** design "The coordinator keeps one prepared connection per tool route" (readiness and validators); spec "Credential changed while prepared".
- **TDD approach.**
  - **RED**, each failing before the change:
    - **`warmContracts`:** compiles each name once, and a later `validate` reuses the validator.
    - **Greeting order:** the supervisor greets only after warming.
  - **Characterization** (passes today, and must keep passing): the credential store changes after the worker starts and before its manifest, and the turn uses the new token.
- **Verification:**
  - `pnpm --filter @invimport/contracts test`
  - `pnpm --filter @invimport/intake-server test`
  - `pnpm typecheck:intake`
- **Risks and decisions:** a warm-up that throws would stop a guest from greeting. `warmContracts` fails only on a faulty schema, which `validate` would also fail on.

- [ ] 3.1 Re-read the code guidelines. Check BI-022's open PRs for `guest-main.ts`, `tool-worker.ts` and `contracts/src/index.ts`, and record the result in `notes.md`.
- [ ] 3.2 RED: add the warm-up and greeting-order tests and record their failures. Add the credential-freshness characterization test and record that it passes.
- [ ] 3.3 GREEN: implement `warmContracts` and its calls.
- [ ] 3.4 Run the contracts and intake tests and typecheck.

## 4. Prepared connections in the coordinator

- **PR delivery:** PR-3.
- **Outcome:** for each tool route, the coordinator keeps one prepared guest connected and idle when the VM's memory allows, and replaces it after a turn takes it. A route whose prepared starts fail backs off. Prepared connections can be turned off with `INTAKE_VM_PREPARED_GUESTS=0`.
- **Scope and approach:**
  - **`lane-offers.ts`.** Add `prepare(route)` and the per-route prepared start, the prepare backoff and the teardown wait, following the design's state table. The existing `next()` and `wait()` keep their behaviour, except that they treat the prepared start as described.
  - **`coordinator.ts`.**
    - `prepareRoutes()` runs on a 1 s timer and on each new offer, for tool routes only.
    - Prepared connections are marked at admission and exempt from `closeIfUnclaimed`. They have a 10-minute idle close, and the 90 s draining wait after they close unclaimed.
    - Probes skip prepared connections in `idlePeer`.
    - The claim of a prepared connection re-reads the generation stamp and closes a stale one.
    - `noConnection` requeues a turn whose route is draining.
    - `turnCapacity()` adds the reserve only while prepared guests are on.
    - A route is prepared only if the memory condition holds.
    - Log the design's PR-3 events.
    - The option is read from `INTAKE_VM_PREPARED_GUESTS`.
  - **Memory reserve.** Raise `ALWAYS_ON_MIB` in `turn-capacity.ts` by the measured reserve.
  - **Settings.** `tooling/dev/environment.cjs` passes `INTAKE_VM_PREPARED_GUESTS` and `INTAKE_VM_GENERATION_FILE` to the worker, and `settings.cjs` validates them.
  - **Generation stamp.** `vm-provision.cjs` writes the stamp, VM file first and then the host file, whenever `ensureBrowserPolicy` changes the profile or the runner is loaded or retagged. `pnpm test:dev` covers the write order.
  - **Docs.** Update the agents architecture's lane and capacity paragraphs and the deployment README.
- **Prerequisites:** task 3.
- **Acceptance:** every scenario in the spec delta; the design's state table, failure table, and capacity and memory rules.
- **TDD approach.**
  - **RED.** Confirm each new case fails before the change:
    - **`LaneOffers` unit tests** for the spec's scenarios: prepared start; no second start while it starts; a leaving waiter doesn't stop it; backoff after a failed start; the draining wait after an unclaimed close.
    - **A seeded random sequence test** over the design's event list. After each event it checks the state table's invariants, and it prints the seed and sequence on failure.
    - **Bridge tests in `shared-vm-startup.test.ts`** with the existing fake relay, for the cases in the verification table.
    - **`shared-vm-turn-capacity.test.ts`** cases at the real `MemTotal` of the 2 GiB and 4 GiB settings, with prepared guests on and off.
    - **Bridge cases** for a probe skipping the prepared connection, a stale stamp closing it, and a capacity-1 relay's turn requeued while its route drains.
  - **GREEN.** The coordinator, offer and constant changes make them pass.
  - **Regressions.** Every bug the sequence test finds gets a hand-written regression.
- **Verification:**
  - `pnpm --filter @invimport/intake-server test`
  - `pnpm typecheck:intake`
  - `pnpm lint:readability`
  - `pnpm test:dev`
  - `guest-bundle-smoke.sh` on a rebuilt runner.
  - A live run through `pnpm dev` with prepared connections on and off, on both routes. The fake-Lima process tests (`concurrent-relay-turns.test.ts`) run as regressions only.
  - **Manual VM evidence on the PR:**
    - peak RSS during start-up and idle RSS of a prepared set per route;
    - the VM at its turn capacity from its real `MemTotal`, with both routes replenishing and a terminal probe running, at 2 GiB and 4 GiB, with no OOM kill;
    - a relay restart and a coordinator restart with prepared connections open, then `docker ps -a` once teardown has run;
    - time from `vm_turn_acquiring` to `vm_turn_admitted` by turn ID, for several turns per route, before and after, prepared and cold;
    - a `vm:setup` profile refresh and a runner retag with a prepared connection idle, then a turn that runs on a fresh guest.
- **Risks and decisions:**
  - If the reserve would drop a 4 GiB VM below 3 turns at its reported `MemTotal`, stop before the coordinator work and amend the plan.
  - BI-022 PR-G2 also changes `coordinator.ts`; check its state before starting.

- [ ] 4.1 Re-read the code guidelines. Check BI-022's open PRs for `coordinator.ts`, `lane-offers.ts`, `turn-capacity.ts` and the agents architecture, and record the result in `notes.md`.
- [ ] 4.2 Measure the start-up peak and idle RSS of one prepared set per route in the VM, and the `MemTotal` of the 2 GiB and 4 GiB settings. Record them and the reserve in `notes.md`, and stop and amend the plan if the 4 GiB VM would fall below 3 turns.
- [ ] 4.3 RED: add the `LaneOffers` cases, the seeded sequence test, the bridge cases and the capacity cases, and record their failures.
- [ ] 4.4 GREEN: implement the prepared start, the prepare loop, the idle-close exemption and 10-minute close, the backoff and teardown wait, the memory condition, the events, the off switch and the allowance.
  - [ ] 4.4.1 Add a hand-written regression for each failure the sequence test found.
- [ ] 4.5 Pass the setting through `tooling/dev`, and update the agents architecture and deployment README.
- [ ] 4.6 Rebuild the runner. Run the smoke script, and do live runs through `pnpm dev` with prepared connections on and off; record the results.
- [ ] 4.7 Gather the manual VM evidence (memory under load, cleanup after relay and coordinator restarts, latency) and attach it to the PR.
- [ ] 4.8 Review PR-3 at its exact head until a round finds nothing blocking, then publish it.
- [ ] 4.9 CI green and PR-3 merged.

## 5. Sync specs and archive

- **PR delivery:** PR-Z, the change's final PR.
- **Outcome:** the delta spec is merged into `openspec/specs/shared-vm-execution/spec.md`, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`.
- **Prerequisites:** tasks 1–4 complete; PR-1, PR-2 and PR-3 merged.
- **Verification:**
  - `pnpm openspec:overlap --change faster-vm-agent-turns`
  - `openspec validate --strict` on the change and the main specs
  - No unchecked box left in `tasks.md`

- [ ] 5.1 Reconcile `tasks.md` so every box outside this task is checked. Check each unchecked line whose action has already been done, in this PR. Do not check work that has not been done: finish it first, or stop and ask the user how to handle it.
- [ ] 5.2 Run `pnpm openspec:overlap --change faster-vm-agent-turns`. If `catch-version-skew-early` has synced first, rewrite this change's modified blocks onto its synced text, keeping both rules (design "Risks and open decisions"). Then sync the delta spec into the main specs.
- [ ] 5.3 Record the final open items in `notes.md`, including a backlog item to remove the launchers' `tsx` fallback once no supported image lacks the bundle label, archive the change, update BI-035's link and status in the index, and check that the index links resolve.

## Delivery evidence and lifecycle follow-up

- **Each PR's description records:**
  - the reviewed commit;
  - check results;
  - VM timings;
  - for PR-3, the memory evidence.

  Evidence is attached to the description (collapsed when there are three or more items), not committed.
- **Before publication:**
  - Update the owning docs and `notes.md`.
  - Run review rounds at the exact head until none finds a blocking issue.
  - Run CI.
- **BI-035 status.** BI-035 moves to In progress with PR-1, and to Done only after PR-3 has merged with its evidence accepted.
- **Final PR.** The sync-and-archive PR closes the change once every other PR has merged.
