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
- **Option 2** adds relay-owned guest state (preparing, ready, removing) and a start-line handshake. That needs a state table, a sequence test and a spec change.

## Goals and constraints

- [Proposal](proposal.md): shorten the time from a turn asking for its guest to its provider being admitted, with turn behaviour, isolation and authority unchanged.
- [Spec delta](specs/shared-vm-execution/spec.md): "Relays carry concurrent turns" and "Relays start guests only on demand" now allow one prepared guest per relay, holding no turn-specific state.
- **Unchanged contracts.** The lane protocol, startup gate, removal proofs and probe rules are unchanged. The coordinator's only change is the always-on allowance constant in `turn-capacity.ts`, which grows by the prepared-guest reserve; the capacity formula and its spec stay as written.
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
  - **Image check.** Each entry point is loaded in the built image under `node --no-experimental-strip-types`, so any remaining `.ts` load fails the check.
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

### Hand a prepared guest to the next turn instead of starting one

**Shape.**

- **Which relays.** Only tool-capable relays (`INTAKE_VM_BUILTIN_TOOLS=1`) prepare guests. `pnpm dev` starts tool-capable relays unless `INTAKE_VM_AGENT_TOOLS=0`. A plain-route relay has no turn directory for the lock and markers below, so it starts guests on demand as today.
- **Preparing a guest.** The relay prepares a guest for its open lane offer. That means starting it through `tool-turn.sh` with a fresh run ID, as today, but connecting it to nothing.

**One rule.** Rounds 1 and 2 of plan review found the same class of problem several times: the relay acted on its own belief about a guest that the VM did not confirm. A lane was freed before its containers were gone, an old image was assumed current, and a fallback outlived its waiter. The design keeps one rule for that class:

> A prepared guest's lane is released only on confirmed VM state (its containers gone). A guest is handed over only if it is ready, and its pinned image and profile are still current, at the handover check. A cold fallback starts only within the coordinator's wait.

The parts below each apply that rule. The sequence test checks it directly as an invariant.

**States.** The relay owns these states:

| State | Entered when | Left when |
| --- | --- | --- |
| *preparing* | The relay spawns the launcher for the open offer. | The supervisor writes `ready` (→ *ready*), or it is lost (→ *removing*). |
| *ready* | The supervisor wrote its `ready` line on stdout. | `go` hands it to a turn (→ *claimed*), or it is lost or superseded (→ *removing*). |
| *claimed* | The relay wrote `start` and joined it to the turn's socket. | Never: from here it is today's turn path, with today's removal-proof rules. |
| *removing* | The relay closed its stdin or killed its launcher. | The launcher or the sweep confirmed its containers gone (→ lane released). |

**Pinned generation.**

- **Image.** `tool-turn.sh` resolves the runner tag to an image ID once, and starts all three containers from that ID.
- **Seccomp profile.** It copies `browser-seccomp.json` into the turn directory and uses the copy. An absent profile is recorded as absent, and the launch is otherwise unchanged from today.
- **Reporting.** The launcher prints the image ID and the profile digest on stderr with its `ready` line.
- **The handover check.** Before a handover, the relay reads the tag's current ID and the profile's current digest in one `limactl shell` round trip (about 0.1 s). If either differs from the guest's pinned values, the relay sends that guest to *removing* and uses a cold start.
- **The window.** A refresh landing between the check and `start` is the same window a cold start has today between resolving the tag and the refresh. So a prepared guest is never staler than a cold one. Superseded guests that no turn asks for stay *ready* until the next `go` or a relay restart. That is accepted: they hold no authority and are never handed over.

**Readiness.**

- **The worker.** The worker calls `warmContracts` for the names it validates, then listens. `tool-turn.sh` already waits for that socket before starting the supervisor.
- **The supervisor.** The supervisor (`guest-main.ts`, `INTAKE_VM_PREPARED=1`) calls `warmContracts`, writes `ready` to stdout, and reads one line from stdin.
  - On `start`, it writes `started` to its `reap` mount, then reads the pairing identity and opens TLS on the rest of stdin, as today.
  - On EOF, it exits with code 0.
  - On anything else, it exits with code 1.
- **No age limit.** A prepared guest lives until it is used, lost or superseded, or its relay stops. It holds nothing that ages: no pairing identity, credential or policy.

**Lost while prepared.**

- **A container exits.** `tool-turn.sh` watches its egress and worker containers with `docker wait` until `start`. If either exits, the launcher ends the guest.
- **The supervisor exits**, or the launcher dies.
- **The offer is refused or dropped**, or the relay stops.

**Handover on `go`.**

1. The relay attaches the socket's `close`/`error` handlers and the stop signal.
2. It confirms the guest is *ready* and of the current generation, waiting at most 5 s for a *preparing* guest.
3. It writes `start\n` and waits for the write's callback.
4. It joins the socket to the child as `carryTurn` does today.
5. It opens the next offer, if the relay is below capacity.

**Fallback.**

- **When.** If step 2 or 3 fails, the guest goes to *removing*. Its removal runs in the background and never delays the turn.
- **How.** The relay starts a cold guest on the same socket, using the offer's own lane, as today. It does so only while the socket is open and the relay is not stopping. Its lane is the one the offer already holds; the guest being removed still holds its own.
- **The deadline.** The fallback has one deadline: the coordinator's 45 s tool-guest wait (`toolWorkerPeerWaitMs`), measured from `go`. If less than the launcher's 15 s worker bound remains, the relay closes the socket instead, and the coordinator requeues the turn as for a busy relay.
- **No bytes before the switch.** No bytes have crossed the socket before step 4, so the switch is safe.

**Removal and the sweep.**

- **The launcher.** `tool-turn.sh`'s cleanup checks after `docker rm -f` that no container with its `bench-intake.turn-dir` label remains.
  - If none remains, it deletes the turn directory and exits with code 0.
  - Otherwise it keeps the turn directory and exits with code 3, a removal the relay cannot confirm.
- **A lane stays reserved until removal is confirmed.** A lane in *removing* is released only on that exit code 0, or when the sweep confirms the containers gone.
- **Lock first.** The launcher takes its lock before it creates its first container, so the sweep never sees a labelled container whose launcher has not yet locked.
- **One sweep, one owner.** Each tool-capable relay runs `prepared-sweep.sh` when it starts and then every 60 s. The sweep is the single owner of every removal the relay couldn't confirm.
  - **Which turns it looks at.** The sweep only considers containers labelled `bench-intake.prepared=1`. Only prepared launches carry that label; cold launches never do.
  - **Which turns it removes.** It removes a prepared turn's containers only if both hold: the turn's launcher lock is free, and the turn has no `started` marker. A handed-over turn always has the marker before any TLS byte crosses, so the sweep never touches it; such a turn stays on the removal-proof path.
  - **Locked and live turns.** A turn whose lock is held belongs to a live launcher, possibly a sibling relay's, and is left alone. A later run of the sweep looks again.
  - **Confirming.** The sweep confirms absence after removal, deletes the turn directory, and reports each confirmed run ID. Each relay releases any lane it holds in *removing* for a reported run ID.

**Capacity and memory.**

- **Per relay.** A prepared guest counts as one of the relay's `INTAKE_VM_RELAY_TURNS` lanes, so prepared, *removing* and running guests together stay within today's per-relay bound.
- **VM-wide, in the coordinator.** The coordinator counts only claimed turns against `turnCapacity()`. So `ALWAYS_ON_MIB` grows by a reserve for one prepared set per tool-capable relay, which is two, sized from the measured idle RSS with a margin.
- **VM-wide, in the relay.** Each relay prepares only when the VM's reported `MemTotal` covers the old allowance, the reserve and one turn's ceilings. It reads `MemTotal` once at start, through the same `limactl` call as its first sweep. This keeps a small VM from preparing at all, instead of relying on the one-turn minimum. The figure is the VM's real `MemTotal` (a "4 GiB" VM reports less), and the evidence uses that figure.
- **Probes.** Terminal probes take lanes as they do today. A prepared guest can serve a probe; then the probe's guest is the prepared one, and the relay replenishes within its lane bound. Probes are not counted in `turnCapacity()` today. That is unchanged and stays out of scope.

**Validators.** A new `warmContracts(names)` in `@invimport/contracts` calls the existing compile-and-cache path. On a cold start the compile moves earlier but costs the same.

**Off switch.** `INTAKE_VM_PREPARED_GUESTS=0` makes the relay behave exactly as today. `pnpm dev` leaves it on.

**Alternatives rejected.**

- **Coordinator-held ready guests** (connected guests waiting for a turn). An older relay did this. It would put the pairing identity and a live connection in every idle guest, and change the coordinator's idle and eviction rules.
- **An age limit.** It added routine teardown churn and edge cases without protecting anything, because a prepared guest holds nothing that ages. The generation check covers the image and the profile.
- **A pool of several prepared guests per relay.** It costs memory with only two relays and the startup gate starting one turn at a time. Concurrent bursts beyond the first turn fall back to a cold start, as today.

### Runner digest

`tooling/dev/runner-digest.cjs` follows the stages a runner build runs and their `COPY` sources. The new `guest-build` stage and its script copy are therefore digest inputs without new code, once the dockerignore admits the script. A case in `tooling/tests/dev-runner-digest.test.cjs` asserts that changing `build-guest.cjs` changes the digest, and that a runner image from before the change is refreshed. The esbuild version is covered through the lockfile the app stage already copies.

### Coordination with BI-022

- **Overlapping files.** BI-022 (`agent-stage-inputs-outputs`) is being worked on in another session. Its later PRs change `native-turn.ts`, `session-runner.ts`, `tool-worker.ts`, the relay and the coordinator. Its open PR-I2 touches none of the files this change edits.
- **How this change limits conflicts.**
  - **Only small edits to BI-022's files.** In `native-turn.ts` and `tool-worker.ts`, this change only adds imports and changes import paths.
  - **The module split is a pure move**, made in its own commit so a rebase can redo it mechanically.
  - **In the relay**, the prepared-guest state sits in new functions beside `carryTurn`. The changes to `startLane` are small.
- **Merge order.** Whichever change lands second rebases. Before each PR here, the implementer checks BI-022's open PRs for these files and records the result in `notes.md`.

## State, authority and failure behavior

### Prepared guest lifecycle (relay process memory, not persisted)

| Field (per guest) | Meaning | Set by | Cleared by | Read by | Invariant |
| --- | --- | --- | --- | --- | --- |
| `prepared.child` | The launcher started ahead of `go`. | The relay, for its open offer, when prepared guests are on, it is below capacity and the VM's memory fits. | Handover, when it becomes the turn's child; release of its lane after confirmed removal. | `go` handling; removal; shutdown. | At most one per relay is *preparing* or *ready*. A handed-over child is never prepared again. |
| `prepared.state` | *preparing*, *ready* or *removing*. | Spawn → *preparing*; the `ready` line → *ready*; any loss, supersession or failed handover → *removing*. | Release of its lane. | `go` handling; capacity count. | Only a *ready* child is handed over. A *removing* child is never handed over or revived, and holds its lane until removal is confirmed. |
| `prepared.runId` | The child's run ID (container names, turn directory). | With `child`. | Release of its lane. | Removal; sweep reports; logs. | Never reused. |
| `prepared.generation` | The image ID and profile digest the launcher pinned. | The launcher's `ready` report. | With `child`. | The handover check. | A child whose generation differs from the current tag and profile is never handed over. |

VM-side markers:

| Marker | Set by | Cleared by | Read by | Meaning |
| --- | --- | --- | --- | --- |
| `bench-intake.prepared=1` label | `tool-turn.sh` when started as prepared. | Container removal. | The sweep. | Only prepared launches are ever swept. |
| `bench-intake.turn-dir` label | `tool-turn.sh`, on every container of the turn. | Container removal. | Launcher cleanup; the sweep. | Ties each container to its turn directory. |
| Launcher lock (`flock` on `$turn/lock`) | The launcher, for its whole life. | Process exit, by the kernel. | The sweep. | A free lock means no launcher owns the turn. |
| `started` in the turn's `reap` directory | The supervisor, on `start`, before any TLS byte. | Deleted with the turn directory, only once no container of the turn remains. | The sweep. | The guest was claimed; the sweep never removes it. |

The coordinator's state is unchanged. A prepared guest has no connection, so the coordinator neither sees it nor counts it. `ALWAYS_ON_MIB` reserves its memory.

**Authority.** While prepared, the guest holds:

- the mounts its route has today: session directory, `claude-store` or `codex-state`, and its egress socket;
- running containers.

It does not hold:

- **The pairing identity.** The supervisor reads it after `start`.
- **A provider credential.** The worker reads the Claude token after its manifest; Codex takes its lock when the app-server starts.
- **A turn policy.** The supervisor writes it after claim; egress refuses public requests without one.
- **A coordinator connection.**

Its authority is therefore the same as a guest between `go` and its turn claim today, for longer. It runs the image and seccomp profile current when it was handed over, as a cold guest does.

**Failures.**

| Event | Result |
| --- | --- |
| Egress or worker exits while unclaimed | The launcher's watch ends the guest → *removing*; the lane is released on confirmed removal, then the relay prepares again after `UNCLAIMED_RETRY_MS`. |
| `docker rm` fails or stalls | The launcher exits with code 3 and keeps the turn directory; the lane stays reserved; the periodic sweep removes and confirms the containers, and releases the lane. |
| `go` while *preparing* | Wait at most 5 s for `ready`; otherwise the guest → *removing*, and the cold fallback runs within the deadline. |
| `go` with a lost or superseded guest | The guest → *removing*; the cold fallback runs within the deadline. |
| The waiter leaves during the fallback | The socket closes; the relay stops the cold launcher through today's `stopGuest` path. |
| The deadline is too short for a cold start | The relay closes the socket; the coordinator requeues the turn. |
| Offer refused or dropped | The prepared guest → *removing*. |
| Relay stops (SIGTERM) | Every prepared guest → *removing*, within the stop bound; whatever survives, the next relay's sweep removes. |
| Relay dies hard | The launcher's trap usually cleans up. A launcher that survives keeps its lock until it exits; a later sweep run removes its containers. |
| `pnpm vm:setup` refresh | The next handover's generation check rejects the old guest; relay restarts end it. |
| `start` written but the child dies before TLS | Same as a guest that dies before its claim today: the coordinator's connection closes, and the existing 30 s closed-before-admission hold applies. |
| Credential signed out or switched while prepared | No effect until the turn: the token is read after the manifest. |

**Events the sequence test injects.** It injects each of these between any two handover steps:

- the child's exit;
- a container loss;
- the `ready` line;
- a generation change;
- a failed or stalled removal;
- a sweep report;
- socket close;
- relay stop;
- offer refusal;
- the deadline passing.

After every step it checks the invariants in the tables above, and the rule in "Hand a prepared guest…".

## Verification strategy

| Outcome or risk | Check | Boundary it establishes |
| --- | --- | --- |
| Every bundle loads without TypeScript and resolves its packages | `build-guest.cjs` fails the build if any external import does not resolve from `dist/guest`. New `tooling/deployment/tests/guest-bundle-smoke.sh`, run in the VM against the built `controlled-provider` target, imports each bundle under `node --no-experimental-strip-types`. The `controlled-lifecycle` target runs the cancellation qualification. | The real image's module resolution. |
| Real guest paths on the bundles | The same smoke script runs, against `controlled-provider`: a tool turn through `tool-turn.sh` on the Claude route and on the Codex route; a plain-route supervisor turn; and the `credential-main` status and `catalog-main` catalogue reads against fixture stores. Any part that cannot run fails it. | The launch commands and every entry point on the real image. |
| No database layer in the guest | Bundle import guard test (esbuild metafile, deny-list) | Static import graph of each entry point. |
| Moved helpers behave the same | Existing session runner and native-turn unit tests, unchanged | Behaviour preserved by the move. |
| Launch commands and test-only stages | `test_tool_turn.py` updated | Launcher arguments. |
| Digest covers the build | `tooling/tests/dev-runner-digest.test.cjs` | Image refresh on build-input change. |
| Prepared-guest states, handover, fallback, removal | Relay tests with a fake `limactl` child: the spec delta's scenarios, plus the seeded random sequence test above, printing the seed and sequence on failure | Relay state machine; not the real VM. |
| Launcher pinning, watch, removal check and sweep | `test_tool_turn.py` cases with the fake Docker. The launcher pins one image ID and the profile copy, and the watch ends an unclaimed set. A failed removal exits with code 3 and keeps the turn directory. The sweep removes an unlocked, unstarted prepared turn, and keeps a started, a locked and an unlabelled one. | Launcher and sweep logic. |
| Supervisor readiness and start line | Unit tests of `guest-main`'s handshake: `ready` after warm-up, `start` followed by TLS bytes in the same chunk, EOF, an oversized line, and the `started` marker written before pairing is read | Guest-side handshake. |
| Credential read after the manifest | Existing native-turn credential tests, plus one case that changes the store after the worker starts but before its manifest | Credential freshness. |
| Validator warm-up | Contracts test that `warmContracts` compiles each name once and that a later `validate` reuses the validator | Cache path. |
| Real cleanup | Manual VM run: SIGTERM and SIGKILL of a relay while its guest is *preparing* and while *ready*; a stalled `docker rm`; then `docker ps -a` once the next relay's sweep has run | Real Docker cleanup. |
| Latency saved | Manual VM evidence on each PR, for several turns per route, before and after: time from `go` to the claim, and from `go` to provider admission. PR-1 adds the timestamps to the relay's JSON events (`guest_go`, `guest_claimed`) and a `vm_turn_admitted` coordinator log line. The startup gate starts one turn at a time, so the order of events pairs them by route. The harness is a live run through `pnpm dev`; the fake-Lima process tests are regressions only. | Real VM; attached to the PR, not committed. |
| Memory under load | Manual VM evidence for PR-3: idle RSS of a prepared set per route; then the VM at its turn capacity, from its real `MemTotal`, with both relays replenishing and a terminal probe running, at the 2 GiB and 4 GiB settings, with no OOM kill; and the relay declining to prepare where `MemTotal` doesn't fit | Real VM. |

The relay tests use a fake child process, so they don't prove the VM behaviour; the smoke script and the manual evidence do.

## Migration, rollout and recovery

- **No data migration.** The change touches no database, contract version or persisted guest state.
- **Rollout.** Rollout is the runner image refresh `pnpm dev` already does when the digest changes, plus relay restarts.
- **Rollback.**
  - **Prepared guests:** `INTAKE_VM_PREPARED_GUESTS=0`, or reverting PR-3. The sweep keeps running with prepared guests off, so it still removes leftovers.
  - **Bundles:** reverting PR-1 restores the `tsx` launches. The image refresh follows the digest.
- **Observability.** The relay logs these events as JSON lines with the run ID, in its existing stderr format:
  - `guest_go`, `guest_claimed` (PR-1);
  - `guest_prepared`, `guest_ready`, `guest_handed_over`, `guest_prepared_lost`, `guest_prepared_superseded`, `guest_removal_unconfirmed` and `guest_swept` (PR-3).

## Risks and open decisions

- **Open decision: who owns a prepared guest's lifecycle (blocks PR-3, not PR-1 or PR-2).** Three plan review rounds kept finding cases where the relay's prepared-guest state disagreed with the VM's or the coordinator's: capacity at one lane, the coordinator's real deadline, lost removal acknowledgements, claimed-but-undispatched guests, and memory held by guests being removed. The relay-owned design above is kept as the record, but PR-3 does not start until one of these replaces it:
  - **A. The coordinator owns it (recommended).**
    - **How it works.** A prepared guest connects and greets as soon as it is ready, and waits as an idle connection of its route. The coordinator keeps at most one such connection per route instead of closing it after 30 s, and counts it in `turnCapacity()`.
    - **What it reuses.** Claim, eviction, deadlines, removal proofs and the image check through the greeting are the coordinator's existing connection machinery. The relay goes back to starting a guest per offer.
    - **The cost.** An idle guest holds the pairing identity and a live connection while it waits, and the coordinator's on-demand rule changes.
  - **B. Keep the relay as owner, with a run ledger in the VM.**
    - **How it works.** A per-run state file that only the launcher writes, reconciled by run ID: preparing, ready, claimed, removed and confirmed.
    - **The cost.** It addresses the reviewer's root cause, but adds a new persisted store, and it still can't see the coordinator's deadline. More review rounds are likely.
  - **C. Drop prepared guests.**
    - **How it works.** `tool-turn.sh` starts the egress, worker and supervisor containers at once instead of one after another. With option 1, that saves part of the start-up without any new lifecycle.
    - **The cost.** It saves less: container start and Node start stay on the turn's path.
- **Idle memory.** Two prepared guests hold their idle footprint permanently. PR-3 measures it first; if the reserve exceeds 448 MiB, PR-3 stops and the plan is amended before the capacity constant changes.
- **Bundling surprises.** A dynamic import or path-relative read added later to the guest graph could break in the bundle. The build's resolution check and the smoke script catch it before merge.
- **BI-022 conflicts.** See "Coordination with BI-022"; the cost is a rebase, not a design conflict.
- **Spec sync order.** `catch-version-skew-early` (Planned) modifies "Relays start guests only on demand" too. Whichever change syncs second rewrites its modified block onto the other's synced text, keeping both rules: compatible-guest selection, and prepared guests. `pnpm openspec:overlap` reports the conflict until then.
- **Bursts.** Concurrent turns beyond the first still start cold. That is accepted; see the rejected pool alternative.
- **Removal is not confirmed for cold guests either.** Today's `abandonGuest` also frees a lane without confirmed removal. This change fixes that only for prepared guests; the cold path keeps today's behaviour. PR-3 records it in the known-issues register if it is not fixed alongside.
