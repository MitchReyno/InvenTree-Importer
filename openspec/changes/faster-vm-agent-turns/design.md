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
- **Unchanged contracts.** The lane protocol, startup gate, claim, removal proofs, probe rules and turn capacity are unchanged. The coordinator gains only timing events and connection-scoped start attribution, which never affects lane or gate decisions.
- **Unchanged containers.** Container flags, mounts, memory ceilings and network isolation are unchanged.
- **BI-022.** BI-022 is changing some of the same files; see "Coordination with BI-022".

## Decisions and alternatives

### Bundle each guest entry point with esbuild in a runner build stage

- **Choice: a new build stage.**
  - `runner.Dockerfile` gains a stage `guest-build`, `FROM app`.
  - The stage copies `intake-server/scripts/build-guest.cjs` and runs it as root. `runner.Dockerfile.dockerignore` already admits it through `!intake-server/`, as it admits `held-guest-main.sh`, so the ignore file doesn't change.
  - The script uses esbuild's JavaScript API to bundle `guest-main.ts`, `tool-worker.ts`, `credential-main.ts` and `catalog-main.ts`.
  - Output goes to `/app/intake-server/dist/guest/<entry>.mjs`, with linked source maps (esbuild `sourcemap: 'linked'`). The `.map` files ship beside the bundles, so `--enable-source-maps` can follow each bundle's `sourceMappingURL`. The build checks that one thrown error's stack frame maps back to a `src/` path.
  - esbuild settings: `platform: 'node'`, `format: 'esm'`, `target: 'node' + process.versions.node`. The target comes from the Node that runs the build, which is the image's own pinned Node; the image has no `.node-version`.
  - The `runner` stage copies `dist/guest` in read-only (root-owned, as `src` is).
  - Every guest launch runs `node --enable-source-maps dist/guest/<entry>.mjs`.
- **Workspace packages are bundled; third-party packages stay external.**
  - **Workspace packages.** `@invimport/contracts`, `@invimport/media-decoder` and their subpaths export TypeScript source (`contracts/package.json` `exports` → `./src/*.ts`). Left external, they would make Node load `.ts` at run time; that only works today because Node 24 strips types. So the script bundles every `@invimport/*` import.
  - **Third-party packages.** A small esbuild plugin marks every other bare specifier external. This keeps native modules (`@napi-rs/canvas`, `sharp`) and package-relative assets out of the bundle. The probe that inlined every package broke on `ajv-formats`' relative requires.
  - **Where external packages resolve.** Externals resolve from `intake-server/dist/guest`, so from `intake-server`'s own `node_modules`, not from the workspace package that imported them. Under pnpm, `@sinclair/typebox`, `ajv` and `jsonc-parser` (imported by the bundled contracts) resolve from `contracts` but not from `intake-server`. So:
    - those packages become direct `intake-server` dependencies, at the versions `contracts` locks;
    - the build script asks esbuild to resolve every external import from `dist/guest`, and fails the build on any that doesn't resolve;
    - the build script also resolves the three known externals by name (`require.resolve` of each), so Knip sees `intake-server` use them: no intake-server source imports them directly, and `pnpm lint:unused` rejects a dependency it can't see used.

    A dependency added to a workspace package later therefore fails the image build, not a turn.
  - **No source left in the output.** `#/*` subpath imports and relative imports are always bundled, never marked external. After the build, the script reads the metafile and fails if any output still imports a `.ts`, `.mts` or `.tsx` path.
  - **No TypeScript at run time.** Every launch passes `--no-experimental-strip-types`, so a remaining `.ts` load fails the guest instead of running slowly. The qualification matrix runs every entry point that way.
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
  - It emits the fixture under its final basename, `tool-worker.mjs`, with its linked `tool-worker.mjs.map`, and copies both over the production pair in the `controlled-lifecycle` target, so a fixture failure maps to the fixture's source.

  The personal target never contains the fixture. The fixture is checked the way it is used: through the cancellation qualification in `tooling/deployment/README.md` (`tests/dispatch/smoke.sh` with `INTAKE_TEST_VM_LIFECYCLE=controlled`), not by a bare import, because it starts a socket server and waits for a peer.
- **`controlled-provider`** only sets provider executables and needs no change.
- **`controlled-greeting`** is `FROM controlled-lifecycle`, so it inherits the bundles. Its entry point, `intake-server/tests/fixtures/held-guest-main.sh`, holds the greeting peer only when an argument equals `src/agents/shared-vm/guest-main.ts`. With the bundle launch that never matches, and the hold would be skipped without an error. PR-1 changes the match to `dist/guest/guest-main.mjs`, and the O3 `greeting-cancel` run must show the fixture's `held` line on the relay's stderr.
- **Fixture launch commands.** `tooling/deployment/tests/test_tool_turn.py` matches the launch command, so it changes with it. `relay.mjs` already writes a `guest_launch` line with `run_id` and `lane_port`, which `relay-turns.test.cjs` checks; PR-1 extends that line rather than adding another: a plain-route record names the supervisor command, a tool-route record is marked `dispatch` and carries none, and the container-command assertions are new. Smoke scripts that run tests through `tsx` inside the image keep doing so, because they run test files, not the guest.

### Keep the database layer out of the guest's imports

- **The import paths.** Two edges reach the database layer:
  - `native-turn.ts` imports runtime helpers from `agents/session/session-runner.ts`, which pulls it in (59 of the worker graph's 165 files import `drizzle-orm` or `pg`).
  - `guest-turn.ts` reaches the database through `synthetic-turn.ts` and `synthetic-lead.ts`, independently of `nativeDriver`, on two edges: `db/authority.ts`, and `media/inputs.ts`, whose `decodeMediaInputs` shares a module with the capture repository, media commands and database-backed reads.
  - **The media decoder.** `decodeMediaInputs`, its canonical encoding and its byte-integrity helpers move to a database-free module under `media/`. Validation and bytes stay exactly as they are; the transaction code stays with its current owner and imports the moved helpers.
  - The helpers that the guest's turn code needs at runtime, on both edges, move to a new `agents/session/turn-runtime.ts` or the nearest database-free owner, which imports no database code.
  - `session-runner.ts` re-exports nothing new. Its own callers import the moved helpers from the new module, and the guest imports only the new module.
  - The implementer uses the bundle's metafile to locate the file edges into the database layer, then reads the source imports on each edge to list the exact helpers, and records them in `notes.md`.
- **Type-only imports stay.** `import type { SessionDriverContext }` is erased, so `tool-worker.ts`'s type import from `session-runner.ts` costs nothing at runtime.
- **The guard.** A test bundles each guest entry with esbuild's metafile. It fails on either of two things: an emitted import of `drizzle-orm`, `pg` or their subpaths, or any resolved input file under `intake-server/src/db/` in the metafile, since a database helper can be inlined and leave no import behind. Further paths can go on a short deny-list kept in the test.
- **Alternative rejected: esbuild tree-shaking.** It cannot drop these imports, because the code it keeps still calls them. The probe bundle still imported `pg` and `drizzle-orm` by name.

### Runner digest

`tooling/dev/runner-digest.cjs` follows the stages a runner build runs and their `COPY` sources. The new `guest-build` stage and its script copy are therefore digest inputs without new code; the dockerignore already admits the script. A case in `tooling/tests/dev-runner-digest.test.cjs` asserts that changing `build-guest.cjs` changes the digest, and that a runner image from before the change is refreshed. The esbuild version is covered through the lockfile the app stage already copies.

### Coordination with BI-022

- **Overlapping files.** BI-022 (`agent-stage-inputs-outputs`) is being worked on in another session. Its later PRs change `native-turn.ts`, `session-runner.ts`, `tool-worker.ts`, the relay and the coordinator. Its open PR-I2 touches none of the files this change edits.
- **How this change limits conflicts.**
  - **Only small edits to BI-022's files.** In `native-turn.ts` and `tool-worker.ts`, this change only adds imports and changes import paths.
  - **The module split is a pure move**, made in its own commit so a rebase can redo it mechanically.
  - **In the relay**, this change only switches launch commands.
  - **In the coordinator**, this change adds four timing events and connection-scoped attribution: who started a guest is carried from the raw offer through the TLS greeting to the claim, so a probe-started guest a turn later claims is reported correctly. The attribution is dropped when the connection closes and never changes lane or gate decisions.
- **Merge order.** Whichever change lands second rebases. Before each PR here, the implementer checks BI-022's open PRs for these files and records the result in `notes.md`.

## State, authority and failure behavior

- **No new state.** The bundles and the import split add no stored or persisted state, and change no contract or database.
- **No change to authority.** Each guest runs the same code with the same mounts, credentials and policy reads as today.
- **Failures.** A bundle that can't load fails the guest before it greets, the same way a broken `tsx` load does today. The build's resolution and TypeScript checks and the qualification matrix catch this before merge.

## Verification strategy

| Outcome or risk | Check | Boundary it establishes |
| --- | --- | --- |
| Every bundle loads without TypeScript and resolves its packages | `build-guest.cjs` fails the build if any external import does not resolve from `dist/guest`, or if any output imports a TypeScript path. The qualification matrix runs every entry point with `--no-experimental-strip-types`. | The real image's module resolution. |
| Real guest paths on the bundles | The qualification matrix below. Every row is required; each selects its cases by name and fails if a selected case does not run, and every step has a time limit and teardown. | The launch commands and every entry point on the real image. |
| No database layer in the guest | Bundle import guard test (esbuild metafile, deny-list) | Static import graph of each entry point. |
| Moved helpers behave the same | Existing session runner and native-turn unit tests, unchanged | Behaviour preserved by the move. |
| Launch commands | `test_tool_turn.py` and `test_operator_key.py` updated | Launcher arguments. |
| Digest covers the build | `tooling/tests/dev-runner-digest.test.cjs` | Image refresh on build-input change. |
| Latency saved | Manual VM evidence on PR-1 and again on PR-2, for several turns on each of the four subscription routes `pnpm dev` starts: Claude and Codex, each tool and plain. `pnpm dev` runs both relays in one mode at a time, so each revision is measured in two matched configurations, with `INTAKE_VM_AGENT_TOOLS` on (the default) and off. `none:plain` is not timed; O1 covers it functionally. Before and after, with both intervals below. Each event carries a monotonic millisecond field (`at_ms`, from `performance.now()`), since `pnpm dev`'s own timestamps are whole seconds. A module-load probe may be added, labelled as a separate probe. The measure is on the coordinator's clock: from a turn attempt starting to look for a connection (`vm_turn_acquiring`) to its provider admission (`vm_turn_admitted`). Each `runTurn` invocation gets its own sample ID, because the turn's identity counter is restored on requeue; a retried turn is a new sample, and an attempt with no admission is reported as a miss, not paired. `vm_turn_admitted` is logged once, at the point the startup gate already admits the provider: its first validated provider frame, which for Claude with a non-default effort is the `sentEffort` frame before the session frame. It is logged only for that admission, never for a gate release caused by failure, timeout or cleanup, and carries the sample ID, route and the peer it ran on. It also records two separate facts about that peer: whether it was already idle when the attempt began acquiring, and who started it — this attempt (by sample ID), another turn attempt (its sample ID), a probe, or an older relay with no `go`. The evidence reports each origin separately, and only connections this attempt started count as its cold start. A unit regression covers a turn that claims a probe-started peer after waiting for its greeting. The cold start's share is also on the coordinator's clock: `vm_guest_go` when `startGuest` writes `go`, and `vm_guest_greeted` at the validated greeting, keyed by the offer's peer and labelled with whether a turn or a probe asked for it. A turn's cold-start time is the pair whose peer matches its admission; probe-started guests are excluded. Unit regressions cover a failed acquisition, a retry and a probe in between, and an effort frame before the session frame. The harness is a live run through `pnpm dev`; the fake-Lima process tests are regressions only. | Real VM; attached to the PR, not committed. |

### Qualification matrix (PR-1, rerun in PR-2)

The matrix reuses the existing harnesses and adds no new smoke script. **Every row has an outer deadline** (20 minutes for O1 and O2, 30 for L1–L3; O3 uses `smoke.sh`'s own per-step and per-mode deadlines). **A failed or timed-out row stops qualification on that VM.** The operator then checks by hand before going on. First, any `pnpm vm:setup` or provisioning script the row started has finished on the host; a provider script runs in its own process group, so it can outlive the row. While provisioning is still running, or its outcome is unknown, qualification stays stopped. Then the row's relays have exited, and `docker ps -a` in the VM shows no container the row started. On the personal installation the long-lived provider services are expected to stay, and are exempt from the no-container check: those are the Claude and Codex management, catalogue and egress services `pnpm vm:setup` provisions. After a failed L3 they are checked separately, by running on the candidate image, or the operator reruns `pnpm vm:setup` before going on. Every other container the row started must be gone. The offline rows (O1–O3) run on a dedicated VM with no provider services, so their check is processes and containers only. The operator removes any leftover by hand, records what was found on the PR, and reruns from that row. The `guest_launch` lines show which commands ran, and they help find leftovers. Automatic cleanup confirmation is deferred to `automatic-qualification-cleanup` (BI-037). **Each row runs in its own environment:** it first clears `INTAKE_VM_CLAUDE_SUBSCRIPTION`, `INTAKE_VM_CODEX_SUBSCRIPTION`, `INTAKE_VM_BUILTIN_TOOLS`, `INTAKE_TEST_VM_LIFECYCLE`, `INTAKE_VM_STATUS_FORWARDING`, `INTAKE_TEST_LIVE_CLAUDE` and `INTAKE_TEST_LIVE_CODEX`, then sets only the values the row names (L3 needs forwarding at its default of on, so it sets nothing there) (for example `env -u … -u … <command>`), so a row run after another from the same shell inherits nothing. Every row runs against a runner built from the same checkout as its launchers, and checks two things:

- **Its own pass condition.** Each row uses the harness's existing condition, unchanged.
- **The commands that really ran.** Each record proves only what its writer launches.
  - **Relay dispatch.** `relay.mjs` already writes `guest_launch` with `run_id` and `lane_port` for every guest it starts; the O3 tests use `lane_port` to find a run (`intake-server/tests/support/vm-smoke-world.ts`). PR-1 keeps that record. On the plain route the relay starts the supervisor container itself, so its record also gains `role: supervisor`, the image reference and the argument list. On a tool route it invokes `tool-turn.sh` through `limactl`, which is not a container launch, so its record gains `role: dispatch` and no container command, and container-command assertions skip it.
  - **Container launches.** `tool-turn.sh`, `personal-claude.sh` and `personal-codex.sh` write a `guest_launch` line just before each container start, with the run ID (for `tool-turn.sh`, the one the relay passed it), the role (`supervisor`, `worker`, `egress`, `credential`, `catalog`), the image reference and the full argument list. A tool turn's worker, supervisor and egress commands are checked from these records, joined to the dispatch record by `run_id`.
  - **Stream.** Every record is one line of JSON on **stderr only**, serialized from the same argument array passed to `docker run`. In `tool-turn.sh`, stdout is the TLS stream to the coordinator through `limactl`, and the worker's ID is captured from stdout by `worker_id=$(isolated -d …)`; a record on stdout would break the greeting or corrupt `worker_id`, so cleanup would miss the exact removal receipt and leave the slot held.

  The row reads these lines, so nothing depends on inspecting containers that `--rm` and teardown have already removed. For the Node roles, "Bundle" means `node --no-experimental-strip-types --enable-source-maps dist/guest/<entry>.mjs`, with no `--import tsx`. Egress keeps `python3 /opt/guest-tools/guest-egress.py`.

| Row | Image | Harness and settings | Pass condition (existing) | Expected launches |
| --- | --- | --- | --- | --- |
| O1 | `controlled-provider` runner, built and loaded as `tooling/deployment/README.md` describes | `tests/dispatch/smoke.sh "$vm" <runner>`, unchanged: its plain relay, the `shared-vm.test.ts` cases (the live ones skip by design) and the synthetic session-worker case | The script's four completed journals, which prove both native plain turns and the synthetic ask/resume session ran | Bundle supervisor for every run |
| O2 | `controlled-lifecycle` runner | The same script with `INTAKE_TEST_VM_LIFECYCLE=controlled` and `INTAKE_VM_STATUS_FORWARDING=0`, as the README's cancellation qualification. Forwarding is on by default, and the smoke guard refuses the status relays' `docker exec` calls (issue #477) | `shared-vm-cancellation.test.ts`'s own assertions: the cancelled turn settles, its capability is revoked, and the sibling stays live and then finishes. This branch exits before the journal count. | Bundle worker (the fixture) and supervisor; egress as today |
| O3 | Each mode's own target: `controlled-lifecycle` for `capacity`, `controlled-provider` for `admission` and `gate-cancel`, `controlled-greeting` for `greeting-cancel` | `tests/dispatch/smoke.sh` once per mode with `INTAKE_TEST_VM_LIFECYCLE` set to it; the script refuses an image whose `bench.fixture-target` label names another target, and turns forwarding off itself. `capacity` needs the README's 4 GiB qualification VM, whose turn capacity is 3; the row records the capacity the warm-up greeting reported, and any other value stops the row before its cases count | Each mode's own process-test assertions. `greeting-cancel` also shows the fixture's `held` line, so the hold engaged on the bundle launch | In every mode: bundle supervisor and bundle worker. The worker is the production bundle in `admission` and `gate-cancel`, and the fixture bundle in `capacity` and `greeting-cancel` |
| L1 | `personal` | The already-linked personal qualification installation: its signed-in provider state, its running provider egress services, and its matching host and guest pairing directories. A fresh `pair.sh` pair has no subscription state or egress sockets and can't run this row. Only the PostgreSQL database and the coordinator port are disposable. One paired plain relay per case, with `INTAKE_VM_CLAUDE_SUBSCRIPTION=1` or `INTAKE_VM_CODEX_SUBSCRIPTION=1`, `INTAKE_VM_BUILTIN_TOOLS` unset, and the test's pairing directory and coordinator port. An owned loopback PostgreSQL, started and removed as `tests/dispatch/smoke.sh` does, with `INTAKE_TEST_ADMIN_URL` and `INTAKE_TEST_ALLOW_CREATE_DATABASE=owned-sandbox`. Then `shared-vm.test.ts` with `--test-name-pattern` set to `sealed personal-subscription session` and `INTAKE_TEST_LIVE_CLAUDE=personal-subscription`, or to `sealed chatgpt-subscription session` and `INTAKE_TEST_LIVE_CODEX=chatgpt-subscription` | The selected case passes; a skip of the selected case fails the row | Bundle supervisor |
| L2 | `personal` | `tests/dispatch/live-tools.sh` four times, each waiting for its own relay to exit (PR-1 bounds that wait) before the next starts: Claude and Codex, each with web `off` and with web `on` (its sixth argument) | Its existing checks. With web `on`, these include the public PDF's bytes and a refused private target, which prove the turn policy was published; with web `off`, the refusals. | Bundle worker and supervisor; egress as today |
| L3 | `personal`, through `pnpm dev`, after `pnpm vm:setup` reprovisions the provider services. The runner tag is mutable and `pnpm vm:setup` leaves current services alone, so a launch line can't prove which build a service runs. The row inspects the running management and catalogue containers instead: each one's immutable `.Image` must equal the candidate image ID, and its configured command must be the expected bundle command. Launch lines, where a reprovision printed them, are supporting evidence only (`vm:setup` prints them as formatted terminal lines, not raw JSON). | Read at the host's owning boundary: <ul><li>**Status.** Every status read L3 counts is a forced read, `GET /api/v1/agents/provider-status?refresh=true`, which bypasses the host's five-second cache (`PROVIDER_STATUS_CACHE_MS`). For Codex it also never joins a coordinator read already in flight (`coordinator.ts` `sharedRead`); for Claude the coordinator passes `false` and may join one, which is acceptable because Claude's `saved` state is read from the saved credential, not a live account check. For Codex, a running management service keeps its last result in memory and may skip a refresh while a check is in flight or too recent, and `checked_at` is derived from a reported age, so neither a refresh nor a newer `checked_at` proves a new check. After the container's image and command are verified, restart that Codex management container to clear its in-memory status, then poll with forced reads for up to 60 s and accept the first `signed_in`, whatever `refreshing` says: a forced read can start another check, so `refreshing` may stay true while checks keep succeeding. With no earlier result in the new process, any `signed_in` comes from a check on the candidate.</li><li>**Profile.** A real shared-VM agent profile with both providers set to subscription authentication, so the catalogue reads use the subscription rows, not the API-key rows.</li><li>**Catalogue.** First take a read-only baseline from the qualification database: each provider's subscription catalogue row, with `refresh_seq`, `refresh_requested_at` and the result timestamps (Claude `attempted_at`, Codex `read_at`). Then request a refresh for each provider, and poll the same rows until `refresh_seq` has advanced, `refresh_requested_at` is cleared, and the result timestamp is newer than the baseline. The request and the result are written together, so a read already in flight from worker start-up can't pass.</li></ul> | <ul><li>Claude's status is `saved`, and its catalogue row's latest attempt has `failure='not_listed'` with `attempt_in=vm`, with an `attempted_at` newer than the baseline; the host derives that from the guest's alias list, the expected result for a setup token. (`not_listed` keeps any earlier list and its metadata, so the attempt fields are what count.)</li><li>Codex's status is `signed_in`, and its catalogue row is a non-empty list with `source=cli` and `read_in=vm`, a `read_at` newer than the baseline and `failure` unset. Its final state, `current`, isn't stored; it is derived by the catalogue API (`model-catalog/api.ts`), so the row reads it from `GET /api/v1/agents/models` after the database poll. A failed requested read keeps the earlier list and timestamps, so the state and failure fields are what show the request succeeded.</li><li>A result no newer than the baseline, an API-key row, or `unavailable` fails the row.</li></ul> | Bundle `credential` and `catalog` |

Offline, `smoke.sh` turns on the Claude tool route for O2 and every O3 mode. It seeds an inert sentinel token only for `admission` and `gate-cancel`, the modes that run the production worker; the fixture-worker modes don't need one. `admission` and `gate-cancel` run on `controlled-provider`, so they launch the production worker bundle with a fixture CLI, and `admission` requires a turn to finish. O2, `capacity` and `greeting-cancel` run on `controlled-lifecycle` or its `controlled-greeting` child, so they launch the fixture worker bundle. L2 is the proof of the production worker with real subscriptions. `test_tool_turn.py` and `test_operator_key.py` check the tool and provider-service launchers' argument lists, including the flag; a new case in `relay-turns.test.cjs` checks the plain relay's argument list the same way.

## Migration, rollout and recovery

- **No data migration.** The change touches no database, contract version or persisted guest state.
- **Rollout.** Rollout is the runner image refresh `pnpm dev` already does when the digest changes, plus restarting `pnpm dev`.
- **Launcher and image from the same version.** The launchers and the runner image must come from the same checkout; mixed versions are not supported.
  - **Managed VM.** `pnpm dev` refreshes the runner when its digest changes, before it starts the relays, so the two always match.
  - **Unmanaged VM.** `pnpm dev` only warns about a stale image, and the warning compares the host-local image, not the one loaded in the VM, so no warning doesn't prove the VM is current. An unmanaged switch follows the version-switch order below, with `pnpm vm:setup` as its refresh step.
  - **Standalone launchers.** Before restarting a manual relay or provider script, load the runner image built from the same checkout.
  - **Where it's documented.** `tooling/deployment/README.md` states both rules. The unmanaged stale-image warning in `vm-setup.cjs` already names `pnpm vm:setup`; PR-1 verifies it and doesn't change it.
  - **Mismatched anyway.** A new launcher on an old image finds no `dist/guest`, so the guest exits before greeting and the turn is handled as any failed start is today. An old launcher on a new personal image still runs, because the image keeps `src` and `tsx` from the app stage. On a controlled target it would run the production source worker instead of the fixture, which replaces only the bundle, so controlled targets need matched launchers to exercise their fixtures.
  - **No check in the launchers.** They don't inspect the image, retry or fall back.
- **One version-switch order.** The relays keep a mutable image tag, and `vm:setup` may run beside them. So every switch on a VM follows the same order: a pull, a revert or rollback in place, or another checkout such as a BI-022 worktree from before PR-1.
  1. Drain: stop starting new turns, and leave the relays running until the running turns settle.
  2. Stop the relays.
  3. Refresh or restore the runner image and reprovision the provider services.
  4. Start the matching launchers.
  5. Confirm one turn.

  Managed `pnpm dev` already does steps 2–4 on restart; the rule matters when `vm:setup` runs beside live relays. The alternative for another checkout is a separate VM. `tooling/deployment/README.md` gives the order.
- **Rollback.**
  - **In the repository.** Reverting PR-2 restores the imports. Reverting PR-1 restores the `tsx` launches, and the image refresh follows the digest. PR-2's guard test needs PR-1's build script, so a full rollback reverts PR-2 first, then PR-1, or restores the last matched release.
  - **Packaged deployment.** The release guide's rollback (`tooling/deployment/README.md`, "Verify a release or roll back the image pair") retains each image pair together with the launcher checkout that matches it. Rolling back restores the previous relay and both provider scripts with the previous images, reprovisions the provider services, and only then restarts. PR-1 updates that section, because an image-only rollback would leave bundle launchers on a runner without bundles.
- **Observability.**
  - **Coordinator events.** The coordinator logs `vm_turn_acquiring` and `vm_turn_admitted` with a per-attempt sample ID, and `vm_guest_go` and `vm_guest_greeted` with the offer's peer and who asked for it (PR-1).

## Risks and open decisions

- **Bundling surprises.** A dynamic import or path-relative read added later to the guest graph could break in the bundle. The build's resolution check and the qualification matrix catch it before merge.
- **BI-022 conflicts.** See "Coordination with BI-022". The cost is a rebase, not a design conflict.
- **Prepared guests deferred.** Container and Node start-up stay on the turn's path. `prepared-vm-guests` (BI-036) owns that, with the findings its draft still has to resolve.
