# Design assessment

## Context and grounding

A VM turn's start-up runs through four owners:

- **The coordinator** asks a relay's lane offer for a guest and gates provider starts one at a time (`intake-server/src/agents/shared-vm/lane-offers.ts`, `startup-gate.ts`).
- **The relay** on the Mac starts the guest through `limactl shell` when the coordinator writes `go` (`tooling/deployment/bridge/relay.mjs`: `startLane`, `awaitStart`, `carryTurn`, `guestArgs`).
- **The guest launcher** in the VM starts the containers. On the tool route this is `tool-turn.sh`, which starts egress (Python), then the worker (`tool-worker.ts`), waits up to 15 s for the worker's socket, then starts the supervisor (`guest-main.ts`) attached to the relay's stdio. The plain route is one `docker run` of `guest-main.ts`.
- **The runner image** supplies the code (`tooling/deployment/images/runner.Dockerfile`), built `FROM` the app image's `runtime` stage. It copies `/app` with `src` as TypeScript and runs it through `tsx`.

The proposal's measurements show where the time goes. A cold `tsx` load of the turn code takes about 1.2 s, and every container is cold. An esbuild bundle takes about 0.6 s, of which a large part is the database packages. The first validator compile takes about 0.5 s. Each `docker run` takes about 0.3 s.

**Complexity.**

- **Option 1** is a build-and-launch change plus a pure module move. It adds a build stage, but no new architecture.
- **Option 2** adds coordinator state: a prepared start, a prepared connection and a backoff per tool route. That needs a state table, a sequence test and a spec change. The relay and the guest launcher don't change.

## Goals and constraints

- [Proposal](proposal.md): shorten the time from a turn asking for its guest to its provider being admitted, with turn behaviour, isolation and authority unchanged.
- [Spec delta](specs/shared-vm-execution/spec.md): "Relays carry concurrent turns" and "Relays start guests only on demand" now let the coordinator keep one prepared guest per tool route, connected and idle, holding no credential or policy.
- **Unchanged contracts.** The lane protocol, startup gate, claim, removal proofs and probe rules are unchanged. The coordinator gains the prepare rule and the idle exemption, and `ALWAYS_ON_MIB` grows by the prepared-guest reserve; the capacity formula and its spec stay as written.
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

### The coordinator keeps one prepared connection per tool route

Mitch chose this owner on 2026-12-08, after three plan review rounds on a relay-owned design kept finding cases where the relay's view of a prepared guest disagreed with the VM's or the coordinator's. Here the coordinator, which already owns lane offers, idle connections, claims, deadlines and capacity, owns the prepared guest too. The relay and the guest launcher don't change.

**Shape.**

- **Asking for a guest ahead of demand.** For each tool route (`claude:tools`, `codex:tools`), the coordinator asks one of the route's lane offers for a guest without a waiter, when all of these hold:
  - the route has an open offer;
  - the route has no prepared connection, starting or idle;
  - nothing holds the route back: the failed-start hold, a prepare backoff, the teardown wait after a prepared connection closed, or the bridge closing;
  - the VM's reported memory fits ("Capacity and memory").
- **What happens next.** The relay starts the guest as it does today and opens its next offer. The guest connects, greets and is admitted into the idle pool, marked *prepared*.
- **Nothing changes for turns.** A turn takes an idle connection exactly as today (`idlePeer`), so a prepared one serves the next turn of its route. Once taken it is an ordinary turn connection, inside the turn's session slot.
- **Probes don't take it.** A terminal probe skips the prepared connection and gets a guest as today. A probe's memory is outside the session slots today; leaving prepared connections out of probes keeps that unchanged, instead of letting a probe consume a reserved set while the route prepares another.
- **Replenishing.** When the prepared connection is taken or closes, the coordinator prepares again on the next poll, subject to the same conditions.
- **Plain routes** (`none:plain`, subscription-only plain relays) are never prepared.

**What changes in the coordinator.**

| Piece | Today | With prepared connections |
| --- | --- | --- |
| `LaneOffers` | Starts a guest only while a route's waiters outnumber its starting guests. | New `prepare(route)`: takes an offer for a guest with no waiter, recorded as the route's *prepared start*. A prepared start counts as a starting guest, so a turn arriving while it starts waits for it instead of starting another. A waiter leaving (`wait()`'s release) never stops the prepared start. A prepared start that closes before admission still sets the existing failed-start hold, and also starts a 5-minute prepare backoff for its route, so a broken route can't keep imposing holds. |
| Idle pool | A guest started for a waiter that has gone is closed after 30 s (`closeIfUnclaimed`). | A prepared connection is exempt from that close. Instead it is closed when it has been idle for 10 minutes, after which the route is prepared again. |
| After a prepared connection closes unclaimed | Nothing. | The route is *draining*: it isn't prepared again until the relay's teardown bound (90 s: `GUEST_EXIT_MS` 60 s, then `GUEST_REMOVE_MS` 10 s, plus a margin) has passed. By then the relay has either seen the launcher exit or run its overdue removal, so the old set and a new one never both count against the route's share of the reserve. A turn of that route that finds no offer while it drains is requeued, never failed as `agent_vm_unavailable` (see below). |
| Polling | Waiters call `demand` every 100 ms. | A 1 s bridge timer, and every new offer, call `prepareRoutes()`. |
| Connection limits | `MAX_TURN_PEERS` (16) bounds turn connections. | Unchanged. A prepared guest uses one of its relay's lanes, so two relays of at most 8 lanes still fit. |
| Capacity | `turnCapacity()` from the reported memory. | Unchanged formula. `ALWAYS_ON_MIB` grows by a reserve for the prepared connections (below). |

**Readiness and validators.**

- **Why there is no separate signal.** The greeting is the readiness signal. A guest greets only after its supervisor is up and, on the tool route, after `tool-turn.sh` has seen the worker's socket.
- **Warming first.** The worker calls a new `warmContracts(names)` before it listens, and the supervisor calls it before it greets. So an admitted prepared connection has its validators compiled.
- **On a cold start** the compile moves earlier but costs the same.

**Authority.**

- **What it holds.** A prepared connection is an admitted guest waiting for a command: TLS with the pairing identity, plus its route's mounts.
- **What it doesn't hold.** The Claude token is read after the manifest arrives, Codex takes its lock when the app-server starts, and the turn's web policy is written after the claim. So it holds no credential or policy.
- **Compared with today.** This is the authority a guest started for a waiter already has for up to 30 s while idle. The change is the duration: up to 10 minutes instead of 30 s. Mitch accepted that trade with this option.

**Generation.**

- **The problem.** `pnpm vm:setup` can retag the runner or replace the browser seccomp profile while `pnpm dev`'s relays run. It doesn't restart them; it tells the developer to restart `pnpm dev`. A prepared guest started before the refresh would otherwise carry the old image and profile into a turn taken after it.
- **The stamp.** Whenever `vm:setup` changes the runner or the profile, it writes a new generation stamp: first to a file in the VM, then to a host file under the VM's state directory. Its path reaches the worker as `INTAKE_VM_GENERATION_FILE`, through `tooling/dev/environment.cjs`. Writing the VM first means a guest started after the host stamp changes always has the new image and profile.
- **The check.** When the coordinator asks for a prepared guest, it records the host stamp it read just before. When a turn would take that prepared connection, the coordinator reads the stamp again. If it differs, the coordinator closes the prepared connection (the route then drains) and the turn gets a guest as if none were prepared.
- **Safe in both directions.** A refresh landing between the recorded read and the guest's start makes a new guest look stale. It is closed needlessly, which is safe.
- **No stamp, no preparing.** With no stamp file, the coordinator prepares nothing.
- **Cold guests.** The relay passes the runner tag, so a guest started cold after a retag already gets the new image. That is today's behaviour and is unchanged.

**Capacity and memory.**

- **Two at most.** The coordinator prepares at most one connection per tool route, so two VM-wide, and it counts them itself.
- **The reserve.** The always-on allowance grows by a reserve covering one set per tool route, at that set's measured peak RSS during start-up (its idle RSS is lower), plus a margin. Each route's share covers either its prepared set or, while the route drains, the old set being removed; the draining wait keeps the two from overlapping. A turn's set is inside the turn's slot, and probes are unchanged.
- **Only while on.** The reserve is added only while prepared guests are on. With `INTAKE_VM_PREPARED_GUESTS=0`, `turnCapacity()` uses today's `ALWAYS_ON_MIB`, so rollback restores today's capacity.
- **The memory condition.** A route is prepared only when the reported `MemTotal` covers the grown allowance plus one turn's ceilings. With no report yet (`vmMemory` undefined), nothing is prepared.
- **The 4 GiB target.** It is checked against the `MemTotal` a 4 GiB Lima VM actually reports, not 4096 MiB. If the reserve would drop that VM below 3 turns, PR-3 stops and the plan is amended.

**Off switch.** `INTAKE_VM_PREPARED_GUESTS=0`, read by the session worker that runs the coordinator, makes the coordinator prepare nothing: exactly today's behaviour. `tooling/dev/environment.cjs` passes it to the worker. `pnpm dev` leaves it on.

**Alternatives rejected.**

- **Relay-owned prepared guests (the earlier design in this plan).** The relay held its own state for each guest (preparing, ready, removing), with a VM sweep and a start line. Three review rounds found the relay, launcher and sweep each holding part of a run's state: lanes at capacity 1, the coordinator's real deadline, lost removal acknowledgements, undispatched claims, and memory held by guests being removed. The coordinator already owns each of these.
- **A run ledger in the VM.** It would fix the relay design's root cause, but add a persisted store, and it still can't see the coordinator's deadline.
- **No prepared guests, with parallel container start.** It saves less, because container and Node start stay on the turn's path.
- **Several prepared connections per route.** They cost memory with the startup gate starting one turn at a time. Concurrent bursts beyond the first turn start cold, as today.

### Runner digest

`tooling/dev/runner-digest.cjs` follows the stages a runner build runs and their `COPY` sources. The new `guest-build` stage and its script copy are therefore digest inputs without new code, once the dockerignore admits the script. A case in `tooling/tests/dev-runner-digest.test.cjs` asserts that changing `build-guest.cjs` changes the digest, and that a runner image from before the change is refreshed. The esbuild version is covered through the lockfile the app stage already copies.

### Coordination with BI-022

- **Overlapping files.** BI-022 (`agent-stage-inputs-outputs`) is being worked on in another session. Its later PRs change `native-turn.ts`, `session-runner.ts`, `tool-worker.ts`, the relay and the coordinator. Its open PR-I2 touches none of the files this change edits.
- **How this change limits conflicts.**
  - **Only small edits to BI-022's files.** In `native-turn.ts` and `tool-worker.ts`, this change only adds imports and changes import paths.
  - **The module split is a pure move**, made in its own commit so a rebase can redo it mechanically.
  - **In the relay**, this change only switches launch commands.
  - **In the coordinator**, PR-3's prepare logic sits in `LaneOffers` and a small `prepareRoutes()` beside `demand()`. The changes to the claim and idle paths are the exemption and the 10-minute close.
- **Merge order.** Whichever change lands second rebases. Before each PR here, the implementer checks BI-022's open PRs for these files and records the result in `notes.md`.

## State, authority and failure behavior

### Prepared connection state (coordinator process memory, not persisted)

| Field | Meaning | Set by | Cleared by | Read by | Invariant |
| --- | --- | --- | --- | --- | --- |
| `LaneOffers` prepared start, per route | The offer the coordinator asked for a guest with no waiter, until its guest is admitted or closes. | `prepare(route)` | Admission, when it becomes the prepared connection; close before admission (→ failed-start hold and prepare backoff); bridge close. | `next()` (counts as starting); `wait()` release (never stops it); `prepareRoutes()`. | At most one per route, and only for a tool route. |
| Prepared connection, per route | The admitted idle connection started by the prepared start. | Admission of the prepared start's peer. | A turn or probe taking it from `idle`; its close; the 10-minute idle close. | `prepareRoutes()`; the idle close; the coordinator's logs. | At most one per route. Starting plus admitted prepared guests number at most one per route. It is never closed by the 30 s unclaimed rule. |
| Prepare backoff until, per route | No prepared start for the route before this time. | A prepared start closing before admission (+5 min); a prepared connection closing unclaimed (+90 s, the draining wait). | Time. | `prepareRoutes()`; `noConnection`'s classification. | No prepared start during it. While draining, a turn of that route that finds no offer is requeued. |
| Generation stamp, per prepared start | The host stamp read just before the prepared start was asked for. | `prepare(route)`. | With the prepared start or connection. | The claim of a prepared connection, which re-reads the host stamp. | A prepared connection is used only when its recorded stamp equals a fresh read. |
| `vmMemory` (existing) | The latest reported `MemTotal`. | A turn greeting. | — | `vmTurnCapacity`, `prepareRoutes()`. | No prepared start without a report, or when the memory condition fails. |

Nothing is persisted. A coordinator restart forgets the prepared state; the relays' guests lose their connections and are torn down as any guest is today.

**Authority.** A prepared connection holds the pairing session and its route's mounts. It holds no provider credential and no turn policy, because the Claude token is read after the manifest, Codex takes its lock at app-server start, and egress has no policy until the claim. It runs no provider. It is today's idle started guest, for longer.

**Failures.**

| Event | Result |
| --- | --- |
| Prepared start closes before greeting | Today's failed-start hold (30 s, all routes). That route then gets a 5-minute prepare backoff. Waiters are unaffected apart from the hold, as today. |
| A turn arrives while the prepared guest is still starting | It counts that start as its route's starting guest and waits for its greeting, within the turn's existing deadline. If the start fails, the turn's existing handling applies: requeue, or `agent_vm_unavailable` when no guest of the route greeted during its wait. |
| Prepared connection drops while idle | Removed from the pool. The relay tears its guest down as for any closed guest. The route drains for 90 s. |
| 10 minutes idle | The coordinator closes it; the same as above. |
| A turn takes it | Today's claim path; its slot, removal proof and teardown are today's. The route is prepared again on the next poll. |
| A turn would take it, but the stamp has changed | The coordinator closes it and the route drains. The turn waits for a guest as if none were prepared. |
| A turn finds no offer while its route drains (relay capacity 1, or every lane busy) | The turn is requeued, as for busy connections, never failed as unavailable. |
| Teardown outlasts the relay's bound | The relay's overdue removal runs, as today for any guest; a removal that still fails is today's abandoned-guest case, not new to prepared guests. |
| Relay restarts or dies | Its connections close, so the prepared connection goes, then the same as above. Today's relay and launcher cleanup applies to its guest. |
| Bridge closes | No prepared start after `lifetime` aborts; open connections close as today. |
| Memory report shrinks below the condition | No new prepared start. An existing prepared connection stays until taken or closed, and is covered by the reserve. |

**Sequence test.** A seeded random sequence test drives `LaneOffers` and the prepare logic through these events, between any two:

- offers opening and closing;
- a prepared start greeting or failing;
- waiters arriving and leaving;
- a turn or probe taking an idle connection;
- an idle prepared connection closing;
- the idle timer and the end of a draining wait;
- a generation stamp change;
- a terminal probe looking for a connection;
- memory reports;
- bridge close.

After each event it checks the invariants in the table. It also checks that a waiter never loses the prepared start through `wait()`'s release, that no prepared start happens during a hold, backoff or drain, that a probe never takes a prepared connection, that a turn never takes one whose stamp is stale, and that a turn waiting while its route drains is requeued, not failed. It prints the seed and sequence on failure.

## Verification strategy

| Outcome or risk | Check | Boundary it establishes |
| --- | --- | --- |
| Every bundle loads without TypeScript and resolves its packages | `build-guest.cjs` fails the build if any external import does not resolve from `dist/guest`, or if any output imports a TypeScript path. The smoke script below runs every entry point with `--no-experimental-strip-types`. | The real image's module resolution. |
| Real guest paths on the bundles | New `tooling/deployment/tests/guest-bundle-smoke.sh`. It builds and loads both test targets itself (`docker build --target controlled-provider` and `--target controlled-lifecycle`), because `pnpm vm:setup` builds only `personal`. Against `controlled-provider` it runs each entry point as it is really used, with `--no-experimental-strip-types`, its own fixture peer and store, a time limit and teardown: <ul><li>a tool turn through `tool-turn.sh` on each route, driven by the existing paired test peer, which asserts the greeting and a finished turn;</li><li>a plain-route supervisor turn, the same way;</li><li>`credential-main` and `catalog-main` against fixture stores, asserting their status and catalogue replies.</li></ul> Against `controlled-lifecycle` it runs the cancellation qualification. Every step has a time limit, so a hang fails the script; nothing is skipped. | The launch commands and every entry point on the real image. |
| No database layer in the guest | Bundle import guard test (esbuild metafile, deny-list) | Static import graph of each entry point. |
| Moved helpers behave the same | Existing session runner and native-turn unit tests, unchanged | Behaviour preserved by the move. |
| Launch commands | `test_tool_turn.py` updated | Launcher arguments. |
| Digest covers the build | `tooling/tests/dev-runner-digest.test.cjs` | Image refresh on build-input change. |
| Prepared start rules and invariants | `LaneOffers` unit tests for the spec's scenarios, and the seeded sequence test above | Coordinator offer state. |
| Prepared connections through the bridge | Bridge tests in `shared-vm-startup.test.ts` with the existing fake relay: an idle tool route gets one prepared connection, a plain route none, the off switch none. A turn takes the prepared connection and the route is prepared again. The 30 s unclaimed close skips it and the 10-minute close takes it. A failed prepared start causes the hold and the backoff. No memory report means no prepare. | Coordinator behaviour with real TLS framing, fake guests. |
| Capacity | `shared-vm-turn-capacity.test.ts` cases for the grown allowance at the real `MemTotal` of the 2 GiB and 4 GiB VM settings | The allowance and the memory condition. |
| Validator warm-up | Contracts test that `warmContracts` compiles each name once and a later `validate` reuses it; a guest test that the supervisor greets only after warming | Cache path and greeting order. |
| Credential read after the manifest | Existing native-turn credential tests, plus one case that changes the store after the worker starts but before its manifest | Credential freshness on a long-idle guest. |
| Latency saved | Manual VM evidence on each PR, for several turns per route, before and after. The measure is the same for cold and prepared turns, on the coordinator's clock: from the turn starting to look for a connection (`vm_turn_acquiring`) to its provider admission (`vm_turn_admitted`). Both lines carry the turn ID, and `vm_turn_admitted` says whether the connection was prepared, started for the turn, or already idle. Probes log neither, so they can't join a turn's sample. Only turns that reach admission count; a turn released from the startup gate by a failure or cleanup is not a sample. The cold start's share is reported separately, also on the coordinator's clock: from `startGuest` writing `go` (`vm_guest_go`) to the guest's validated greeting (`vm_guest_greeted`), both keyed by the offer's peer, since the relay sees only encrypted TLS. The harness is a live run through `pnpm dev`; the fake-Lima process tests are regressions only. | Real VM; attached to the PR, not committed. |
| Memory under load | Manual VM evidence for PR-3: idle RSS of a prepared set per route; then the VM at its turn capacity, from its real `MemTotal`, with both routes' prepared connections replenishing and a terminal probe running, at the 2 GiB and 4 GiB settings, with no OOM kill | Real VM. |
| Cleanup | Manual VM run: a relay restart and a coordinator restart with prepared connections open, then `docker ps -a` showing no leftover turn containers once teardown has run | Real Docker cleanup. |

## Migration, rollout and recovery

- **No data migration.** The change touches no database, contract version or persisted guest state.
- **Rollout.** Rollout is the runner image refresh `pnpm dev` already does when the digest changes, plus restarting `pnpm dev`.
- **Launcher and image in either order (PR-1).** A relay or provider service script can be restarted from a new checkout before the new runner is loaded, or rolled back after it. Both orders keep working:
  - **New launcher, old image.** The runner image gets a label, `org.invimport.guest-format=bundle-1`. Each launcher (`tool-turn.sh`, `relay.mjs` `guestArgs`, `personal-claude.sh`, `personal-codex.sh`) resolves the tag once, with one `docker image inspect` that returns the image ID and the label together, and starts every container of the set by that image ID. A retag between the inspect and the launch therefore can't mix images, or pair the bundle command with an image that lacks the bundles. Without the label, it launches through `tsx` as today. The smoke script retags between the inspect and the launch to check this.
  - **Old launcher, new image.** The image still contains `src`, `tsx` and the workspace packages, because it is built `FROM` the app stage. An old launcher's `node --import tsx src/…` therefore still runs.
  - **Removal.** The `tsx` fallback is removed once no supported image lacks the label. This change does not remove it; task 5 records the follow-up.
  - **Tests.** `test_tool_turn.py` covers both branches of the label check, and the smoke script runs the new launchers against an image without the label.
- **Rollback.**
  - **Prepared connections:** `INTAKE_VM_PREPARED_GUESTS=0`, or reverting PR-3.
  - **Bundles:** reverting PR-1 restores the `tsx` launches. The image refresh follows the digest.
- **Observability.**
  - **Coordinator events.** The coordinator logs `vm_turn_acquiring` and `vm_turn_admitted` with the turn ID, and `vm_guest_go` and `vm_guest_greeted` with the offer's peer (PR-1), and `vm_prepared_started`, `vm_prepared_ready`, `vm_prepared_taken`, `vm_prepared_closed` and `vm_prepared_backoff` with the route (PR-3).

## Risks and open decisions

- **Idle memory.** Two prepared connections hold their idle footprint permanently. PR-3 measures it first. If the reserve would drop a 4 GiB VM (at its reported `MemTotal`) below 3 turns, PR-3 stops and the plan is amended before the constant changes.
- **Longer-lived idle guests.** A prepared connection holds the pairing session for up to 10 minutes rather than 30 s. Mitch accepted this with option A.
- **Bundling surprises.** A dynamic import or path-relative read added later to the guest graph could break in the bundle. The build's resolution check and the smoke script catch it before merge.
- **BI-022 conflicts.** See "Coordination with BI-022". PR-3 now edits `coordinator.ts` and `lane-offers.ts`, which BI-022 PR-G2 also changes. The cost is a rebase, not a design conflict.
- **Spec sync order.** `catch-version-skew-early` (Planned) modifies "Relays start guests only on demand" and the idle-connection eligibility rule. A prepared connection is an ordinary idle connection to that rule, so the two compose. Whichever change syncs second rewrites its modified block onto the other's synced text. `pnpm openspec:overlap` reports the conflict until then.
- **Bursts.** Concurrent turns beyond the first still start cold. That is accepted; see the rejected alternatives.
