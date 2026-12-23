# Design assessment

## Context and grounding

The [proposal](proposal.md) describes the closure. The [agent runtime boundary](../../../../intake-server/src/agents/ARCHITECTURE.md#shared-vm-session-driver) and [worker setup](../../../../intake-server/src/agents/worker.md#shared-vm-session-driver) describe what the coordinator guarantees: one TLS server for paired guests, lane offers from relays on a TCP front, per-service allowances, and turn admission bound to an offer.
None of those guarantees change. This is a nontrivial refactor because the four services share connection bookkeeping and `connected`, which the status, catalogue and command answers all read. `vmMemory` is turn state: `noteMemory` sets it from a turn greeting and `turnCapacity()` reads it.

The shared-VM folder already keeps state in small classes with explicit lifetimes: `LaneOffers` (`lane-offers.ts`), `StartupGate` (`startup-gate.ts`) and `Frames` (`frames.ts`). The split follows that pattern.

## Goals and constraints

- The limits, the peer bookkeeping and each of the three guest services (status, catalogue, command) are separate modules, each owning the state listed below and receiving everything else as constructor or function arguments. Turn admission, the turn lanes and turn running stay in `coordinator.ts` (Mitch, 2026-12-23).
- `startSessionBridge(directory, port, options, statusTiming, catalogTiming, turnTiming)` keeps its signature and returns the same members: `driver`, `confirmReaped`, `endProofWaits`, `providerStatus`, `modelCatalog`, `credentialCommand`, `turnCapacity` and `close`.
- Every refusal code, frame, deadline, limit, log event (`vm_lane_outdated`, `vm_turn_capacity`, …) and timing event (`vm_turn_acquiring`, `vm_guest_go`, `vm_guest_greeted`, …) stays as it is and is emitted in the same order.
- Each open TODO moves with its code and keeps its issue ID.
- Order of event listeners on a socket stays the same: the close listener that clears bookkeeping today runs before any listener a service adds later.

## Decisions and alternatives

### Module owners

All new files live under `intake-server/src/agents/shared-vm/bridge/`. Each module owns the state named here; everything else reaches it as a constructor or function argument.

| Module                                                          | Owns                                                                                                                                                                                                                                                                                            | PR |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -- |
| `limits.ts`                                                     | Every peer allowance and their sum, `MAX_PEERS`. No imports from other bridge modules                                                                                                                                                                                                           | A  |
| `peers.ts`                                                      | `BridgePeers`: every admitted TLS connection, the single close cleanup, `vmReachable()`                                                                                                                                                                                                         | A  |
| `status-service.ts`, `catalog-service.ts`, `command-service.ts` | Each service's peers, allowance, borrowed reads or command, outdated mark (`markOutdated`) and absent answers                                                                                                                                                                                   | A  |
| `greeting.ts`                                                   | `serviceProvider`                                                                                                                                                                                                                                                                               | A  |
| `coordinator.ts`                                                | Pairing, the TLS server and handler with its greeting dispatch and turn admission, the front server, lane offers, the idle pool, turn lanes, probes, reap proofs, the VM memory report, `runTurn` and the `driver` (all unmoved), the two lifetime controllers, wiring, and the returned object | —  |

### Dependency direction

Calls go downward only: coordinator → services → peers → limits; greeting imports nothing from the bridge. A service needs only `BridgePeers`'s type and two methods, so it imports the type only. A helper wanted by two units moves to a lower module before either consumer moves. Any import the derivation (below) finds going upward or sideways stops the PR.

### Invariants the split must keep

- **Close cleanup.** One synchronous close listener, registered right after `connected.add`, deletes the socket from the sets it clears today: `connected`, `turnSockets`, `admittedTurns`, `idle` and each service's sockets and peers. It is the first close listener the coordinator adds to the TLS socket. Other per-socket state is held in weak collections (`rich`, `reapPeers`, `probePeers`, `trailerPeers`, `providerRoutes`, `statusProvider`), and `routeAdmissions` is a per-route count that is never decremented; neither changes. The raw transport's own close listener, which removes it from `transports`, is on a different socket and stays where it is. The turn sets (`turnSockets`, `admittedTurns`, `idle`) stay in `coordinator.ts`, which registers their deletions inside the same listener. The deletions are on disjoint collections with nothing running between them, so the order of the units' `forget` calls is free; the single registration and its position are not.
- **Observation factory.** `options.beginObservation` allocates request order for both status reads and credential commands. Both services receive the same factory, and each keeps when it allocates, when it awaits persistence and when it rechecks its deadline.
- **Failure contract.** Each greeting refusal stays thrown at the same logical check, in the same order relative to the state changes around it, and still reaches the TLS handler's existing `catch`. The turn refusals written inline in the handler today (for example `runner_capacity` and `runner_protocol_mismatch`) stay there; a service refusal may move into the service's `admit` together with its check. No refusal becomes a returned value or is caught on the way. The handler's `catch` destroys the socket, and no other caller acts on a greeting refusal. The absent-service answers differ per service and stay so, in the order outdated, unreachable, unavailable:

  | Service   | Outdated                    | VM unreachable                                       | Connected, no peer               |
  | --------- | --------------------------- | ---------------------------------------------------- | -------------------------------- |
  | Status    | `'guest_outdated'`          | `'vm_unreachable'` (`!vmReachable()`)                | `'service_unavailable'`          |
  | Catalogue | `failure: 'guest_outdated'` | `failure: 'vm_unreachable'` (`connected.size === 0`) | `failure: 'unavailable'`         |
  | Command   | `outcome: 'guest_outdated'` | `outcome: 'vm_unreachable'` (`!vmReachable()`)       | `outcome: 'service_unavailable'` |
- **Detached callbacks.** `credentialCommand`, `providerStatus` and `modelCatalog` now come from service objects. The worker detaches `credentialCommand` (as `send`), and calls `providerStatus` and `modelCatalog` through the returned object; a functional test detaches `providerStatus`. All three stay callable without `this`: the returned object binds each to its service, so a class method is never copied onto the bridge unbound. `confirmReaped`, `driver` and `turnCapacity` are unmoved and stay detachable.
- **Lifetimes.** State is created when `startSessionBridge` runs, cleared per socket on close and ended by `close()`, which aborts `lifetime` and `closing`, destroys every transport and closes the front server, as today.

### Derived, not planned

The design does not list each moved body's inputs, line numbers, timers, types or tests: two review rounds showed such lists go stale or miss entries. PR-A's first task derives them from the code at its base with tools, and records them in `notes.md` before any code moves:

- free variables and reassigned bindings of each moved body (`pnpm typecheck:intake` after a trial move, plus a search for assignments to closure `let`s);
- throws and the callers that act on them, listeners registered and their order;
- runtime imports and importers (the import graph), checked against the dependency direction;
- timer calls (`tooling/clock/timer-audits.cjs`) and the `clock-rule.json` entries they need, per file;
- test obligations (`pnpm test:obligations`), used only to decide registrations: register what a new file owes, never an entry it does not owe;
- the tests that reach each moved file: the closure of the runtime import graph over test entry points, plus a search for tests that launch the moved code in a process (worker, guest or CLI entry points). The obligations register records chosen evidence only, so it does not list every reaching test.

PR-A stops and returns to design when the derivation finds a dependency that would go upward or form a cycle, a reassigned binding a service would need, an invariant above that a move would change, or a refusal whose order or state would change.

### Alternatives considered

- **The full split: services, then greeting dispatch and turn lanes, then one turn** (three PRs). Deferred (Mitch, 2026-12-23). Turn admission holds the reservation order, the reassigned memory bindings, probe state shared with reap proofs, and helpers that close over turn state, and BI-034 PR-C2 and BI-077's bridge retirement PR are about to change it. Reconsider it as a new change once those land; the earlier plan is in this change's history.
- **Split by protocol layer** (front, TLS admission, framing, services). Rejected: the churn comes from changes to one service at a time.
- **One shared `ServicePool`.** Rejected: the three allowances are equal (two connections per provider) but counted differently. Status counts admitted sockets, the catalogue counts idle peers plus borrowed reads, and commands count idle peers plus a reservation flag. Making the counting uniform would change which connection is refused at the limit.
- **Rewriting every body onto instance fields.** Rejected: it turns every line into written code. Bodies move verbatim.

## State, authority and failure behavior

No persisted state is added or changed, so no field lifecycle table is needed. In-memory state moves owner as the module table says, with the lifetimes above.

Authority stays where it is: only a paired, authorised guest whose greeting passes the checks is admitted; only a turn connection started from a lane offer and naming that lane is a turn peer; a lost connection is never evidence of exit (`confirmReaped` still requires `worker_removed`).

## Verification strategy

The functional suites that reach the coordinator run unchanged on PR-A. Its derivation task lists them from the import graph and the process-launch search. They include the provider-status, model-catalogue, credential-command and policy files.

New unit tests are colocated with each new module and run in the unit project, with in-process fake guests speaking `Frames` over loopback TCP and the installed manual clock. They cover `serviceProvider` in `greeting.test.ts`, and admission at each allowance, the absent answers, outdated marks set and cleared, and close cleanup for each service and `BridgePeers`.

A real pairing needs `openssl` in a child process, so TLS composition stays covered by functional tests. `coordinator.ts` keeps its unit-test gap entry.

Locally PR-A runs the fast suite, `pnpm typecheck:intake`, `pnpm lint:readability`, `pnpm format:check`, `pnpm test:obligations`, the clock audit, and the functional files its derivation lists, through `pnpm db:intake test:files`. Full tiers run in CI.

Core flows touched: none in behaviour. The `settings-agents` flow tests are the evidence, unchanged.

## Migration, rollout and recovery

No migration, deployment step or data change. The guest image is unchanged, so no runner image refresh is needed. Rolling back is reverting the PR.

## Risks and open decisions

- **Ordering against other changes.** PR-A can start now. BI-011, BI-077, BI-034 and BI-032 change turn admission, turn lanes and `runTurn`, which this change no longer moves.
- **Hidden ordering in the closure.** The invariants above and PR-A's derivation are the guard, with the service functional suites.
- **Decided (Mitch, 2026-12-23):** the smaller option, PR-A only. The turn side is deferred (Alternatives).
- **Decided (Mitch, 2026-12-22):** priority Medium.
