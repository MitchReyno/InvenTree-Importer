# Implementation and delivery tasks

## Plan context

- **Planning artifacts.** The [proposal](proposal.md) states the problem, the measurements and the reuse assessment, and recommends:
  - esbuild bundles;
  - moving the database layer out of the guest's imports;
  - prepared guests in the relay;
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
| 3. Prepared-guest handshake, launcher and sweep in the VM | Intake server, contracts, launcher | 2 | Spec "Idle relay", "Credential changed while prepared", "Relay dies with a prepared guest", "Removal not confirmed"; design "Hand a prepared guest…" (readiness, pinned generation, removal and the sweep, validators) |
| 4. Prepared guests in the relay | Relay, coordinator constant, deployment, docs | 3 | Spec delta, all scenarios; design state tables, failures, handover ordering, capacity and memory |
| 5. Sync specs and archive | Lifecycle | 1–4 merged | Archived change, synced spec |

## PR delivery map

| Bundle | Outcome and included work | Task/checklist coverage | Why this boundary is sensible | Prerequisites and merge order | Base, branch and subject | Verification and merge gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-0 | This plan and BI-035 | Planning | Review the plan before code | None | `interactive-app` ← `docs/faster-vm-agent-turns`; `docs(faster-vm-agent-turns): plan faster VM agent turns` | `openspec validate --strict`, Markdown lint, plan review rounds, CI |
| PR-1 | Guests run prebuilt bundles | 1 | One build-and-launch change; touches no BI-022 TypeScript, so it can merge while BI-022 is in flight | PR-0 | `interactive-app` ← `feat/faster-vm-agent-turns-bundles`; `feat(faster-vm-agent-turns): run the guest from prebuilt bundles` | Deployment and dev tests, process tier on a rebuilt runner, VM timings on the PR, review, CI |
| PR-2 | The guest stops loading the database layer | 2 | A pure move in BI-022's files, kept apart so a rebase on either side stays mechanical | PR-1 | `interactive-app` ← `refactor/faster-vm-agent-turns-guest-imports`; `refactor(faster-vm-agent-turns): keep the database layer out of the guest` | Intake unit tests, guard test, process tier, VM timings on the PR, review, CI |
| PR-3 | A prepared guest per relay (blocked on the lifecycle-owner decision) | 3, 4 | The guest handshake, launcher watch and sweep, and the relay state that drives them only work together, and the spec change lands with them | PR-2 | `interactive-app` ← `feat/faster-vm-agent-turns-prepared-guests`; `feat(faster-vm-agent-turns): keep a prepared guest per relay` | Relay scenario and sequence tests, launcher and guest tests, smoke script, process tier with prepared guests on and off, memory-under-load, cleanup and latency evidence on the PR, review, CI |
| PR-Z | Sync the delta spec into the main specs and archive the change | 5 | Closes the change once its delivered work has merged | Every other bundle merged | `interactive-app` ← `docs/faster-vm-agent-turns-archive`; `docs(faster-vm-agent-turns): sync specs and archive` | Overlap check, strict validation, no unchecked box in the archived `tasks.md`, review, CI |

## 1. Guest bundles in the runner image

- **PR delivery:** PR-1.
- **Outcome:** every guest entry point runs from an esbuild bundle built into the runner image, so no turn or guest service loads TypeScript through `tsx`.
- **Scope and approach:**
  - **Dependencies.** Add `esbuild` 0.28.2 as a direct `intake-server` dependency, at the version `tsx` already locks. Also add `@sinclair/typebox`, `ajv` and `jsonc-parser` at the versions `contracts` locks, because inlined contracts code resolves them from `intake-server`.
  - **Build script.** Add `intake-server/scripts/build-guest.cjs`. It bundles `guest-main`, `tool-worker`, `credential-main` and `catalog-main` to `dist/guest/*.mjs` with source maps, and writes a metafile beside them. It bundles `@invimport/*` packages, keeps third-party packages external, and targets the running Node's version. It fails the build if any external import doesn't resolve from `dist/guest`. It takes an `--entry` option, which the `controlled-lifecycle` build stage uses to bundle the lifecycle fixture after copying it beside `frames.ts` (design "The test-only image stages follow the bundles").
  - **Image.** Add the `guest-build` stage to `runner.Dockerfile`, admit the script in `runner.Dockerfile.dockerignore`, and copy `dist/guest` into `runner`. `controlled-lifecycle` copies its bundled fixture over `dist/guest/tool-worker.mjs`.
  - **Smoke script.** Add `tooling/deployment/tests/guest-bundle-smoke.sh`, run in the VM against the built `controlled-provider` target. It loads every bundle under `node --no-experimental-strip-types`, then runs a tool turn on the Claude route and on the Codex route through `tool-turn.sh`, a plain-route supervisor turn, and the `credential-main` status and `catalog-main` catalogue reads against fixture stores. Any part that cannot run fails the script, rather than being skipped.
  - **Timing.** Add `guest_go` and `guest_claimed` to the relay's JSON events, and a `vm_turn_admitted` log line where the coordinator records provider admission. Each PR can then measure from `go` to the claim and to admission; the startup gate's one-at-a-time starts pair the events by route.
  - **Launch commands.** Change the launches in `tool-turn.sh`, `relay.mjs` `guestArgs`, `personal-claude.sh`, `personal-codex.sh` and the runner `CMD` to `node --enable-source-maps dist/guest/<entry>.mjs`.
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
  - Before and after timings from `go` to claim and to provider admission, for a few turns per route, attached to the PR.
- **Risks and decisions:** a path-relative read or dynamic import in the guest graph would fail only in the bundle. The smoke script is the gate. The one eval `Worker` (`claude-store-reader.ts`) takes a source string and is unaffected.

- [ ] 1.1 Re-read the shared and intake-server code guidelines and the deployment README. Check BI-022's open PRs for the files above, and record the result in `notes.md`.
- [ ] 1.2 RED: update `test_tool_turn.py` to expect the bundle launch, add the runner-digest case for `build-guest.cjs`, and write `guest-bundle-smoke.sh`. Run each and record the expected failures.
- [ ] 1.3 GREEN: deliver the build and launch changes.
  - [ ] 1.3.1 Add the esbuild dependency and `scripts/build-guest.cjs`, and confirm `pnpm-lock.yaml` gains no new package.
  - [ ] 1.3.2 Add the `guest-build` stage, the dockerignore exception, the `runner` copy and the `controlled-lifecycle` override.
  - [ ] 1.3.3 Switch every guest launch command, and update the dispatch smoke matchers.
  - [ ] 1.3.4 Add the `guest_go`, `guest_claimed` and `vm_turn_admitted` events, and measure the baseline with them before the bundles are switched on.
- [ ] 1.4 Rebuild the runner with `pnpm vm:setup`. Run `guest-bundle-smoke.sh`, the process tier's shared-VM tests and a live turn per route on it, and record the results for the PR.
- [ ] 1.5 Update the deployment README and agents architecture.
- [ ] 1.6 Measure from `go` to claim and to provider admission, before and after, for each route. Attach the results to the PR, and record any departure from the design in `notes.md`.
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

## 3. Prepared-guest handshake, launcher and sweep in the VM

- **PR delivery:** PR-3.
- **Outcome:**
  - A guest started as prepared warms its validators, pins its image and profile, and reports `ready`. It does nothing turn-specific until the relay writes `start`.
  - An unclaimed guest that loses a container ends.
  - A failed removal is reported, not hidden.
  - One sweep removes, and confirms gone, the prepared guests no launcher owns and no turn claimed.
- **Scope and approach:**
  - **Supervisor handshake.** `guest-main.ts`, when `INTAKE_VM_PREPARED=1`:
    - calls `warmContracts`, then writes `ready` to stdout;
    - reads one line of at most 16 bytes from stdin;
    - on `start`, writes `started` to `/run/reap` before reading the pairing identity, then hands the rest of stdin to TLS unchanged;
    - on EOF exits with code 0; on any other line exits with code 1.

    Without the variable, the guest starts as today.
  - **Validator warm-up.** Add `warmContracts(names)` to `@invimport/contracts`, using the existing compile-and-cache path. The worker calls it before it listens.
  - **Launcher.** `tool-turn.sh`, when started as prepared:
    - resolves the image tag to an ID once, and copies `browser-seccomp.json` into the turn directory (recording its absence if missing), then uses both for every container;
    - reports the pinned image ID and profile digest on stderr;
    - labels its containers `bench-intake.prepared=1` and `bench-intake.turn-dir=<dir>`;
    - takes `flock` on `$turn/lock` before its first container and holds it for its life;
    - watches egress and worker with `docker wait` until `start`.

    Its cleanup, in every mode, checks that no labelled container remains. If none does, it deletes the turn directory and exits with code 0; otherwise it keeps the turn directory and exits with code 3.
  - **Sweep.** Add `tooling/deployment/bridge/prepared-sweep.sh`. It considers only `bench-intake.prepared=1` containers, removes those whose launcher lock is free and whose turn has no `started` marker, confirms they are gone, deletes their turn directories, and prints the run IDs it confirmed.
- **Prerequisites:** task 2, and the open decision on who owns a prepared guest's lifecycle (design "Risks and open decisions"). Tasks 3 and 4 are rewritten for the chosen option before PR-3 starts.
- **Acceptance:**
  - Spec "Idle relay": no pairing connection while prepared.
  - Spec "Credential changed while prepared", "Relay dies with a prepared guest" and "Removal not confirmed".
  - Design "Hand a prepared guest…": readiness, pinned generation, lost while prepared, removal and the sweep, validators.
- **TDD approach.** RED first, each failing before the change:
  - **Handshake:** `ready` after warm-up; `start` followed by TLS bytes in the same chunk; EOF; an oversized line; `started` written before pairing is read.
  - **`warmContracts`:** compiles once and is reused.
  - **Credential freshness:** the store changes after the worker starts and before its manifest, and the turn uses the new token.
  - **`test_tool_turn.py`, with the fake Docker:**
    - one image ID and the profile copy are used for all three containers, including when the tag moves mid-launch and when the profile is absent;
    - the watch ends an unclaimed set;
    - a failed removal exits with code 3 and keeps the turn directory;
    - the sweep removes an unlocked, unstarted prepared turn and keeps a started, a locked and an unlabelled one.
- **Verification:**
  - `pnpm --filter @invimport/contracts test`
  - `pnpm --filter @invimport/intake-server test`
  - `pnpm typecheck:intake`
  - `pnpm test:deployment`
  - `pnpm lint:tooling`
- **Risks and decisions:**
  - Bytes the relay sends right after `start` must reach TLS intact. The same-chunk case covers this.
  - The watch stops at `start`, so a claimed turn keeps today's teardown path.

- [ ] 3.1 Re-read the code guidelines. Check BI-022's open PRs for `guest-main.ts`, `tool-worker.ts`, `contracts/src/index.ts` and `tool-turn.sh`, and record the result in `notes.md`.
- [ ] 3.2 RED: add the handshake, warm-up, credential-freshness, launcher and sweep tests, and record their failures.
- [ ] 3.3 GREEN: implement the handshake, `warmContracts` and its calls, the launcher's pinning, labels, lock, watch and removal check, and the sweep script.
- [ ] 3.4 Run the contracts, intake and deployment tests, typecheck and the tooling lint.

## 4. Prepared guests in the relay

- **PR delivery:** PR-3.
- **Outcome:** each tool-capable relay keeps one prepared guest when the VM's memory allows, and hands it to the next turn. It falls back to a cold start within the coordinator's wait, and releases a lane only on confirmed removal. Prepared guests can be turned off with `INTAKE_VM_PREPARED_GUESTS=0`.
- **Scope and approach:**
  - **Relay states.** `relay.mjs` gains the *preparing*, *ready* and *removing* states and the fields in the design's table, beside `carryTurn`.
  - **Handover.** On `go`, the relay runs the five-step handover. It waits at most 5 s for a *preparing* guest, and checks the generation in one `limactl` round trip.
  - **Fallback.** The cold fallback runs only while the coordinator's 45 s wait leaves at least the launcher's 15 s bound; otherwise the relay closes the socket. It never waits on a removal.
  - **Removal and the sweep.** A guest being removed keeps its lane until its launcher exits with code 0 or the sweep reports it. The sweep runs at relay start and every 60 s, also when prepared guests are off.
  - **Memory gate.** The relay reads the VM's `MemTotal` at start, and prepares only if it covers the allowance, the reserve and one turn.
  - **Events.** Log the design's PR-3 events.
  - **Memory reserve.** Raise `ALWAYS_ON_MIB` in `turn-capacity.ts` by the measured reserve, and update its tests and the agents architecture's capacity paragraph.
  - **Settings.** `tooling/dev/vm.cjs` passes `INTAKE_VM_PREPARED_GUESTS` through, and `settings.cjs` validates it.
  - **Docs.** Update the agents architecture's lane paragraph and the deployment README.
- **Prerequisites:** task 3.
- **Acceptance:** every scenario in the spec delta; the design's rule, state tables, failure table, capacity and memory.
- **TDD approach.**
  - **RED.** Add to `tooling/tests/relay-turns.test.cjs`, with a fake `limactl` child, and confirm the new cases fail before the change:
    - **The spec's scenarios:**
      - an idle relay: tool-capable, plain, off, and with too little memory;
      - the handover;
      - the last free lane;
      - a guest that isn't usable (exited, lost a container, superseded);
      - removal not confirmed;
      - too little of the wait left;
      - relay stop, and relay death followed by a sweep;
      - a full relay.
    - **Relay-specific cases:**
      - `go` while *preparing*;
      - a write failure on `start`;
      - the waiter leaving during the fallback;
      - an offer refused while a guest is being prepared;
      - a terminal probe served by the prepared guest.
    - **A seeded random sequence test** over the design's event list, with events injected between the five handover steps. After every step it checks the design's rule and the state tables' invariants, and it prints the seed and sequence on failure.
    - **`turn-capacity` tests** for the new allowance, at the real `MemTotal` of the 2 GiB and 4 GiB VM settings.
  - **GREEN.** The relay and constant changes make them pass.
  - **Regressions.** Every bug the sequence test finds gets a hand-written regression.
- **Verification:**
  - `node --test tooling/tests/relay-turns.test.cjs tooling/tests/dev-vm.test.cjs`
  - `pnpm test:dev`
  - `pnpm lint:tooling`
  - `pnpm --filter @invimport/intake-server test`
  - `guest-bundle-smoke.sh` on a rebuilt runner.
  - A live run through `pnpm dev`, with prepared guests on and off, on both routes. The fake-Lima process tests (`concurrent-relay-turns.test.ts`) run as regressions only.
  - **Manual VM evidence on the PR:**
    - idle RSS of a prepared set per route;
    - the VM at its turn capacity from its real `MemTotal`, with both relays replenishing and a terminal probe running, at 2 GiB and 4 GiB, with no OOM kill;
    - the relay declining to prepare on a VM too small;
    - SIGTERM and SIGKILL of a relay while its guest is *preparing* and while *ready*, then `docker ps -a` once the next relay's sweep has run;
    - a stalled `docker rm`;
    - a `pnpm vm:setup` refresh between preparation and claim, with the turn using a fresh guest;
    - time from `go` to the claim and to provider admission, for several turns per route, before and after.
- **Risks and decisions:**
  - If the measured reserve exceeds 448 MiB, stop before the relay work and amend the plan (design "Risks and open decisions").
  - Record the cold path's unconfirmed removal in the known-issues register, unless it is fixed alongside.

- [ ] 4.1 Re-read the code guidelines. Check BI-022's open PRs for `relay.mjs`, `turn-capacity.ts` and the agents architecture, and record the result in `notes.md`.
- [ ] 4.2 Measure the idle RSS of one prepared set per route in the VM, and record it and the reserve in `notes.md`. Stop and amend the plan if the reserve exceeds 448 MiB.
- [ ] 4.3 RED: add the relay scenario cases, the relay-specific cases, the seeded sequence test and the `turn-capacity` cases, and record their failures.
- [ ] 4.4 GREEN: implement the states, handover, generation check, deadline-bound fallback, confirmed release, periodic sweep, memory gate, events, off switch and allowance.
  - [ ] 4.4.1 Add a hand-written regression for each failure the sequence test found.
- [ ] 4.5 Pass the setting through `tooling/dev`, and update the agents architecture and deployment README. Claim a known-issues entry for the cold path's unconfirmed removal, unless it is fixed in this PR.
- [ ] 4.6 Rebuild the runner. Run the smoke script, and do live runs through `pnpm dev` with prepared guests on and off; record the results.
- [ ] 4.7 Gather the manual VM evidence (memory under load and on a small VM, cleanup after stop, kill and a stalled removal, refresh between preparation and claim, latency) and attach it to the PR.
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
- [ ] 5.3 Record the final open items in `notes.md`, archive the change, update BI-035's link and status in the index, and check that the index links resolve.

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
