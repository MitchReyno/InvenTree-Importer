# Design assessment

## Context and grounding

The [proposal](proposal.md) describes the closure. The [agent runtime boundary](../../../intake-server/src/agents/ARCHITECTURE.md#shared-vm-session-driver) and [worker setup](../../../intake-server/src/agents/worker.md#shared-vm-session-driver) describe what the coordinator guarantees: one TLS server for paired guests, lane offers from relays on a TCP front, per-service allowances, and turn admission bound to an offer.
None of those guarantees change. This is a nontrivial refactor because the four services share connection bookkeeping and two values (`connected` and `vmMemory`) that more than one service reads.

The shared-VM folder already keeps state in small classes with explicit lifetimes: `LaneOffers` (`lane-offers.ts`), `StartupGate` (`startup-gate.ts`) and `Frames` (`frames.ts`). The split follows that pattern.

## Goals and constraints

- Each guest service, the turn lanes and the shared admission are separate modules, each owning the state listed below and receiving everything else as constructor or function arguments.
- `startSessionBridge(directory, port, options, statusTiming, catalogTiming, turnTiming)` keeps its signature and returns the same members: `driver`, `confirmReaped`, `endProofWaits`, `providerStatus`, `modelCatalog`, `credentialCommand`, `turnCapacity` and `close`.
- Every refusal code, frame, deadline, limit, log event (`vm_lane_outdated`, `vm_turn_capacity`, …) and timing event (`vm_turn_acquiring`, `vm_guest_go`, `vm_guest_greeted`, …) stays as it is and is emitted in the same order.
- Each open TODO moves with its code and keeps its issue ID.
- Order of event listeners on a socket stays the same: the close listener that clears bookkeeping today runs before any listener a service adds later.

## Decisions and alternatives

### Target modules

All new files live under `intake-server/src/agents/shared-vm/bridge/`.

| Module                | Owns                                                                                                                                                                                                 | Moved from `coordinator.ts`                                                                                                                              |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `greeting.ts`         | Pure classification of a guest's first frame into a service peer or a turn peer with its flags, or one of today's refusal codes, using `outdatedGuestService` from `guest-services.ts` | The checks in the TLS connection handler (lines 340–440), `serviceProvider` and `refuseOutdatedPeer` |
| `peers.ts`            | `BridgePeers`: every admitted TLS connection, the `MAX_PEERS` limit, the close cleanup each unit registers, and `vmReachable()`                                                                      | `connected`, the `close` listener (321–335), `vmReachable` |
| `status-service.ts`   | Status peers per provider, their allowance, shared in-flight reads and the outdated mark for the status service | `statusSockets`, `statusProvider`, `statusPeers`, `borrowed`, `reads`, `outdated.status`, `admitStatusPeer`, `absentReason`, `statusPeer`, `readProvider`, `sharedRead`, `providerStatus` |
| `catalog-service.ts`  | Catalogue peers per provider, `catalogBorrowed`, the outdated mark                                                                                                                                  | `catalogSockets`, `catalogPeers`, `catalogBorrowed`, `outdated.catalog`, `admitCatalogPeer`, `absentCatalog`, `catalogPeer`, `modelCatalog`, `catalogAnswer`                  |
| `command-service.ts`  | Command peers per provider, `commandBorrowed`, the outdated mark, `commandAvailable`                                                                                                                 | `commandSockets`, `commandPeers`, `commandBorrowed`, `outdated.command`, `admitCommandPeer`, `absentCommand`, `commandPeer`, `credentialCommand`, `exchangeCommand`            |
| `turn-lanes.ts`       | `TurnLanes`: the front TCP server and `sniff`, `LaneOffers`, launches, the idle pool, admitted turns and their lanes, route admissions, the startup gate, the VM memory report, probes and reap proofs | `front`, `transports`, `offers`, `launches`, `turnLaunch`, `idle`, `admittedTurns`, `routeAdmissions`, `lanes`, `rich`, `reapPeers`, `probePeers`, `trailerPeers`, `providerRoutes`, `turnSockets`, `startupGate`, `outdatedLanes`, `vmMemory`, `loggedCapacity`, `boundLane`, `noteOutdatedLane`, `noteMemory`, `closeIfUnclaimed`, and `sniff` through `enterStartup`, `probeConnections`, `confirmReaped` |
| `turn-run.ts`         | One turn over an admitted connection: the MCP client, deliveries, raw-output trailer and terminal probe                                                                                             | `runTurn` and the `driver` it backs                                                                                                                      |
| `coordinator.ts`      | `startSessionBridge`: pairing, the TLS server, wiring the units together, the returned object, and the two lifetime controllers (`closing`, `lifetime`)                                               | What remains                                                                                                                                             |

The module-level helpers already outside the closure (`guestRoute`, `routeKey`, `bridgeStatus`, `probeTerminal`, `turnSelector`, `noConnection`) move beside their one user, or into `bridge/routes.ts` when several units use them.
The constants move with the unit that uses them; `MAX_PEERS`, which sums every allowance, stays in `peers.ts` and imports each service's allowance.

### Shared state crosses units only through named methods

Two values are read by more than one service today:

- `vmReachable()` (whether any TLS peer is admitted) is read by the status and command answers, and the catalogue reads `connected.size` directly (design B). `BridgePeers` owns `connected` and exposes `vmReachable()`; each service receives the `BridgePeers` instance.
- `vmMemory` is written by turn admission and read by `turnCapacity()`. `TurnLanes` owns it and exposes `turnCapacity()`; `startSessionBridge` returns that method.

The per-service outdated marks are separate sets today (`outdated.status`, `.catalog`, `.command`), each written by `refuseOutdatedPeer` or its own admission and read only by its own answers, so each moves into its service, which exposes `markOutdated(provider)` for `refuseOutdatedPeer` to call. `noteOutdatedLane` and `outdatedLanes` keep the `runner_lane_outdated` report a spec requires and move unchanged into `TurnLanes`.
In PR-A the TLS handler keeps its inline checks and calls `BridgePeers.admit(socket)` and the matching service's `admit`. In PR-B it becomes: `BridgePeers.admit(socket)`, then `classifyGreeting(greeting, protocol)`, then a call to the matching service's `admit` or to `TurnLanes.admitTurn`. The handler keeps its `try`/`catch` that destroys the socket on any refusal, and the `settled` wrapper stays.

### Services keep their own admission rules

The three service allowances look alike but differ: status counts admitted status sockets per provider; the catalogue counts peers plus borrowed reads; the command service counts peers plus one borrowed command.
A shared `ServicePool` class was considered and rejected for this change: making the rules uniform would change which connection is refused at the limit. Each service keeps its rule verbatim; they share only the `StatusProvider`-keyed peer map type.

### Move code verbatim, pass state explicitly

Each moved function keeps its body. It receives the state it used to close over as an explicit parameter (the owning unit's instance, or a named state object destructured once at the top of the function), so the body's lines are unchanged.
This keeps each PR reviewable as a move with `git diff --color-moved=dimmed-zebra`, and lets the [written-lines rule](../../../TESTING.md#written-lines-are-covered) count the bodies as moved. Signatures, constructors and the composition in `startSessionBridge` are written code and get unit tests.
Rejected: rewriting each function onto `this.` fields. It reads the same but turns every line into written code, so the coverage rule would demand unit coverage of turn and command paths that today only functional tests reach.

### Moved-code contracts

Each unit's inputs, failure answers, dependencies, order and registry entries, traced from the code at `765e9c8a`. A PR that finds the code has moved re-traces its rows before moving anything.

**A. Inputs and shared state.** Each row lists what the unit reads or writes outside itself, the owner after the split and how the value crosses the boundary.

| Unit | Outer state it reads or writes | Owner after the split | How it crosses |
| --- | --- | --- | --- |
| `BridgePeers` | `connected` (written at admission and on close) | `BridgePeers` | `vmReachable()` and `connectedCount()`, read by the services; `admit(socket)` and `onClose(forget)`, called by the coordinator |
| Status service | `statusSockets`, `statusProvider`, `statusPeers`, `borrowed`, `reads`, `outdated.status`; reads `vmReachable()` and `options.beginObservation`; uses the module clock | Status service | `BridgePeers` and the options passed to its constructor |
| Catalogue service | `catalogSockets`, `catalogPeers`, `catalogBorrowed`, `outdated.catalog`; reads `connected.size` directly (not `vmReachable()`), `closing.signal` and `catalogTiming` | Catalogue service | `BridgePeers`, the coordinator's `closing.signal` and `catalogTiming` passed to its constructor. `closing` stays in the coordinator, which aborts it in `close()`. |
| Command service | `commandSockets`, `commandPeers`, `commandBorrowed`, `outdated.command`; reads `vmReachable()` and `closing.signal`; calls `options.commandAvailable` after admission | Command service | As for the catalogue service, plus `options.commandAvailable` passed to its constructor |
| Greeting classification | Pure, over the greeting and `outdatedGuestService` | `greeting.ts` | Returns a classification. The coordinator's handler then calls `refuseOutdatedPeer`, the service's `admit`, or `TurnLanes.admitTurn`. |
| `TurnLanes` | `offers`, `launches`, `turnLaunch`, `idle`, `admittedTurns`, `turnSockets`, `routeAdmissions`, `lanes`, `rich`, `reapPeers`, `probePeers`, `trailerPeers`, `providerRoutes`, `startupGate`, `outdatedLanes`, `vmMemory`, `loggedCapacity`, `transports`; reads `lifetime.signal` and `closing.signal`; hands TLS connections to the TLS server (`server.emit('connection', …)`) | `TurnLanes` | `lifetime` and `closing` signals and an `acceptTls(socket)` callback from the coordinator. `transports` is destroyed by `TurnLanes.close()`, which the coordinator's `close()` calls. |
| Turn run | `runTurn` and `driver`; reads `turnConnection`, `probeConnections`, `lanes`, `offers`, `trailerPeers`, `turnLaunch`, `idle`, `closing.signal`, `reportDrop` and `evidenceReplyMaxBytes` | `turn-run.ts` | A `TurnLanes` instance plus the coordinator's `closing.signal`, `reportDrop` and `evidenceReplyMaxBytes` |

**B. Failure contract.** Every refusal keeps its code, payload shape and precedence. The absent-service answers differ per service and keep the order outdated, then unreachable, then unavailable:

| Service | Function | Outdated | VM unreachable (test) | Connected, no peer |
| --- | --- | --- | --- | --- |
| Status | `absentReason` | `'guest_outdated'` | `'vm_unreachable'` (`!vmReachable()`) | `'service_unavailable'` |
| Catalogue | `absentCatalog` | `{ kind: 'failure', failure: 'guest_outdated' }` | `{ kind: 'failure', failure: 'vm_unreachable' }` (`connected.size === 0`) | `{ kind: 'failure', failure: 'unavailable' }` |
| Command | `absentCommand` | `{ provider, outcome: 'guest_outdated' }` | `{ provider, outcome: 'vm_unreachable' }` (`!vmReachable()`) | `{ provider, outcome: 'service_unavailable' }` |

Greeting refusals (`runner_service_outdated`, `runner_capacity`, `runner_protocol_mismatch`, `runner_lane_mismatch`, `runner_lane_unbound`, `runner_turn_policy_unsupported`, `runner_evidence_release_unsupported`) are thrown inside the handler's `try`. Its `catch` destroys the socket, as today. Classification returns a refusal value only to the handler, which throws the same `Error` at the same point. No other caller acts on these refusals.

**C. Dependency direction.** Calls only go downward, with no cycle at any PR:

- After PR-A: `coordinator.ts` → each service → `peers.ts`. The turn code and the handler stay in `coordinator.ts`.
- After PR-B: `coordinator.ts` → `greeting.ts` (pure) and `turn-lanes.ts` → `peers.ts`; services → `peers.ts`. `runTurn` and `driver` stay in `coordinator.ts` and call `TurnLanes` methods.
- After PR-C: `coordinator.ts` → `turn-run.ts` → `turn-lanes.ts` → `peers.ts`.

Module helpers used by more than one unit (`guestRoute`, `routeKey`, `socketRouteKey`, `turnSelector`) move to `bridge/routes.ts` in the PR that first needs them in two files, before their consumers move. `serviceProvider` (line 510), used by all three services' `admit` and by `refuseOutdatedPeer`, is pure and moves in PR-A into `bridge/greeting.ts`, which PR-B then extends with `classifyGreeting`. `refuseOutdatedPeer` stays in the handler and calls the service's `markOutdated(provider)`.

**D. Order.**
- The close listener registered at admission (lines 321–335) keeps its single registration and its order. `BridgePeers` calls each registered `forget` in the order today's listener deletes its sets: turn sets first, then status, catalogue and command.
- `socket.on('error')` and the 60-second greeting timeout stay in the handler, after that listener.
- Each `admit*` keeps its statement order: provider check (`serviceProvider`), capacity refusal, set additions, `socket.setTimeout(0)`, frame registration, clearing the outdated mark, and for commands `options.commandAvailable()` last. A refused admission therefore still leaves the greeting timeout armed.

**E. Registries that name moved code.**
- `intake-server/clock-rule.json` allows `coordinator.ts` 5 socket-timeout calls. They sit at lines 337 and 417 (handler) and 534, 546 and 559 (`admitStatusPeer`, `admitCatalogPeer`, `admitCommandPeer`). PR-A moves three of them to the service files and splits the entry: 2 calls for `coordinator.ts`, 1 for each service file, each with its reason. `tooling/clock/timer-audits.cjs` checks the counts.
- `tooling/test-obligations/gaps.txt` keeps `coordinator.ts`'s unit-test gap.
- No table-ownership entry is affected, because the coordinator runs no SQL of its own; status DB waits go through imported services.

### Alternatives considered for the whole change

- **Split by protocol layer** (front, TLS admission, framing, services) rather than by service. Rejected: the churn comes from changes to one service at a time (status, catalogue and command each had their own changes), so a service boundary matches how the code changes.
- **One file per service but still one closure** (functions imported and called with the closure's variables). Rejected: it moves code without naming who owns the state.

## State, authority and failure behavior

No persisted state is added or changed, so no field lifecycle table is needed. The in-memory state moves as the module table above lists; its lifetime is unchanged: created when `startSessionBridge` runs, cleared per socket on `close`, and ended by `close()` (which aborts `lifetime` and `closing`, destroys every transport and closes the front server).

Authority stays where it is: only a paired, authorised guest whose greeting passes classification is admitted; only a turn connection started from a lane offer and naming that lane is a turn peer; a lost connection is never evidence of exit (`confirmReaped` still requires `worker_removed`).
Failure paths keep their codes: `runner_capacity`, `runner_protocol_mismatch`, `runner_lane_mismatch`, `runner_lane_unbound`, `runner_turn_policy_unsupported`, `runner_evidence_release_unsupported` and the service answers `guest_outdated`, `vm_unreachable` and `service_unavailable`.

Order risks and how the design holds them:

- **Close cleanup.** Today one `close` listener, registered right after admission, clears every set. After the split, `BridgePeers.admit` registers one listener that calls each unit's `forget(socket)` in the same order, so no unit sees a closed socket still listed and no later listener runs first.
- **Greeting dispatch.** The outdated-service check (`outdatedGuestService`), then status, catalogue, command, then the turn checks run in today's order inside `classifyGreeting`, so a greeting that matches two rules is refused or admitted as now.
- **Timers.** `clock.after` timers (`closeIfUnclaimed`, the offer-line timer) move with `TurnLanes`. The five native `socket.setTimeout` calls are listed under E with their `clock-rule.json` entries.

## Verification strategy

Existing tests pin the behaviour; none is changed except its imports:

| Unit                                | Tests that already pin it                                                                                                                                                                                    |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Greeting admission and peer limits  | `shared-vm-policy`, `shared-vm-lanes`, `shared-vm-provider-status`, `model-catalog`, `shared-vm-credential-command` (functional)                                                                              |
| Status, catalogue, command services | `shared-vm-provider-status`, `shared-vm-claude-catalog`, `model-catalog`, `shared-vm-credential-command`, `credential-process`, `src/agents/provider-status.service.functional.test.ts`                      |
| Turn lanes, probes and reap proofs  | `shared-vm-lanes`, `shared-vm-lane-sequence` (seeded sequence), `coordinator.deadlines`, `coordinator.turn-capacity`, `concurrent-relay-turns`, `shared-vm-terminal`, `stale-slots`, `tests/agents/shared-vm-cancellation` |
| One turn                            | `shared-vm-turn-end`, `shared-vm-raw-output`, `shared-vm-deliveries`, `shared-vm-tool-images`, `shared-vm-synthetic-failure`, `stage-profile-vm`, `tests/agents/shared-vm-tools`                           |

New unit tests, colocated with each new module, run in the unit project:

- `greeting.test.ts`: a table of greetings (every service protocol, each turn flag combination, mixed providers, an extra key on a service greeting) with the classification or refusal code expected, written out by hand, each refusal next to an accepted control.
- `peers.test.ts`, `status-service.test.ts`, `catalog-service.test.ts`, `command-service.test.ts`, `turn-lanes.test.ts`: in-process fake guests speaking `Frames` over loopback TCP socket pairs, with the installed manual clock, covering admission at each allowance, the answer when no peer is connected, outdated marks set and cleared, close cleanup, and a turn connection admitted only from its own offer.
  The units take an already-authorised `Socket`; TLS authorisation stays in `coordinator.ts`. These are unit tests under the [intake placement rules](../../../intake-server/TESTING.md#layout-and-scripts): their own loopback listeners, no child process.
- A real pairing needs `openssl`, which `tests/support/vm-pairing.ts` runs as a child process, so a test of the TLS composition is functional. `coordinator.ts` keeps its unit-test gap entry for the composition that remains, which the functional tests in the table cover; each new module's own unit test is what the change ships.

Test obligations: each new unit's own unit test is colocated. A new file that owes a functional test under [What a change ships](../../../TESTING.md#what-a-change-ships) gets a `testedBy` entry in `tooling/test-obligations/register.json` naming the existing suite that reaches it:

- `turn-run.ts`: `shared-vm-raw-output`, `stage-profile-vm` (web tools) and `tests/agents/shared-vm-tools`.
- `turn-lanes.ts`: `shared-vm-lanes`.

`pnpm test:obligations` checks that each entry reaches its file.

Locally each PR runs the fast suite, `pnpm typecheck:intake`, `pnpm lint:readability`, `pnpm format:check`, `pnpm test:obligations` and the individual functional files from the table for the units it moves, with `pnpm db:intake test:files`. The full functional tier runs in CI only.

Core flows touched: none in behaviour. The change moves code under three flows and their existing flow tests are its evidence, unchanged:

- `agent-turn`: `src/agents/concurrent-relay-turns.functional.test.ts` and `tests/agents/shared-vm.functional.test.ts`.
- `settings-agents` (status and catalogue): `src/agents/provider-status.service.functional.test.ts` and `src/agents/model-catalog/model-catalog.functional.test.ts` as the register names them.
- `agent-cancel-recover` (reap proofs): `src/agents/stale-slots.functional.test.ts`.

## Migration, rollout and recovery

No migration, deployment step or data change. The guest image is unchanged, so no runner image refresh is needed. Rolling back is reverting the PR.

## Risks and open decisions

- **Ordering against other changes.** Each PR waits only for the changes to the code it moves:
  - PR-A (peers and the three services) moves code that no pending change touches. BI-011 PR-A has merged (#1144), so PR-A can start now.
  - PR-B (greeting classification and turn lanes) waits for three things:
    - BI-011 PR-C, which moves the `bench-lane/1` offer constant into the family rule that feeds `noteOutdatedLane`;
    - BI-011 PR-F, which removes the plain lane from turn admission and lane routing;
    - BI-077's bridge PR, which edits two route checks in the coordinator's synthetic path.
  - PR-C (one turn) waits for BI-077's bridge PR (the release hold in the synthetic tool path) and for BI-011 PR-F, which removes the plain path there.
- **Concurrent edits.** BI-034's guest capability work spans its PR-C1 (one parser for the turn greeting's capability map, which lands in `greeting.ts`) and PR-C2 (claiming only a compatible guest and reporting `agent_vm_outdated`, which lands in `turn-lanes.ts`). BI-032 task 6 changes `readProbeAnswer` decoding, which `runTurn` calls at line 1717, so it overlaps PR-C. Whichever change lands second rebases; if one is being implemented when the matching PR starts, let it merge first.
- **Hidden ordering in the closure.** A function may rely on another having run first on the same socket. The verbatim move and the unchanged listener order keep that; the lane sequence test and the functional table above catch a change.
- **Unit tests without TLS.** Because units receive an authorised socket, their tests run over plain loopback TCP. A case that only TLS can show (an unauthorised peer, a wrong identity) stays in `shared-vm-policy.functional.test.ts`.
- **Decided (Mitch, 2026-12-22):** priority Medium.
