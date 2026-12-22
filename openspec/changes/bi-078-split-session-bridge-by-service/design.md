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

### Module owners

All new files live under `intake-server/src/agents/shared-vm/bridge/`. Each module owns the state named here; everything else reaches it as a constructor or function argument.

| Module | Owns | PR |
| --- | --- | --- |
| `limits.ts` | Every peer allowance and their sum, `MAX_PEERS`. No imports from other bridge modules | A |
| `peers.ts` | `BridgePeers`: every admitted TLS connection, the single close cleanup, `vmReachable()` | A |
| `status-service.ts`, `catalog-service.ts`, `command-service.ts` | Each service's peers, allowance, borrowed reads or command, outdated mark (`markOutdated`) and absent answers | A |
| `greeting.ts` | `serviceProvider` (PR-A), then the pure dispatch of a first frame to outdated service, status, catalogue, command or turn candidate (PR-B) | A, B |
| `lane-routing.ts` | Pure route helpers used by more than one unit. Helpers that close over turn state, such as `socketRouteKey`, stay in `TurnLanes` | B |
| `turn-lanes.ts` | `TurnLanes`: the front server, offers, launches, idle pool, admitted turns and lanes, startup gate, probes, reap proofs, the outdated-lane report and the VM memory report | B |
| `turn-run.ts` | One turn over an admitted connection, and the `driver` | C |
| `coordinator.ts` | Pairing, the TLS server and handler, the two lifetime controllers, wiring, and the returned object | — |

### Dependency direction

Calls go downward only, at every PR: coordinator → turn-run → turn-lanes → peers → limits; coordinator → services → peers → limits; greeting and lane-routing import nothing from the bridge. A service needs only `BridgePeers`'s type and two methods, so it imports the type only. A helper wanted by two units moves to a lower module before either consumer moves. Any import the derivation (below) finds going upward or sideways stops the PR.

### Invariants the split must keep

- **Greeting order and reservation.** The handler snapshots the peer key and its lane waiter (`offers.startedFor`) before it awaits the greeting, and `admitTurn` receives both. Then, in today's order: outdated-service refusal; status, catalogue or command admission; and only for anything else, the turn capacity check and the reservation in `turnSockets`, then capability, provider, policy, evidence and protocol checks, then lane binding with the snapshotted waiter. `classifyGreeting` decides only the service-or-turn branch. The turn steps move together, unchanged, into `TurnLanes.admitTurn`. A wrong-protocol turn greeting at full capacity stays refused for capacity, and a refused turn greeting holds its reserved place until its socket closes, as today. The greeting timeout is cleared only on admission, as today.
- **Close cleanup.** One synchronous close listener, registered right after `connected.add`, deletes the socket from the sets it clears today: `connected`, `turnSockets`, `admittedTurns`, `idle` and each service's sockets and peers. It is the first close listener the coordinator adds to the TLS socket. Other per-socket state is held in weak collections (`rich`, `reapPeers`, `probePeers`, `trailerPeers`, `providerRoutes`, `statusProvider`), and `routeAdmissions` is a per-route count that is never decremented; neither changes. The raw transport's own close listener, which removes it from `transports`, is on a different socket and stays where it is. The deletions are on disjoint collections with nothing running between them, so the order of the units' `forget` calls is free; the single registration and its position are not.
- **Reassigned bindings.** `vmMemory` and `loggedCapacity` are reassigned by `noteMemory` and read by `turnCapacity()` and the capacity log. The owner writes them directly (`this.vmMemory = …`), so these assignments are exempt from the verbatim rule. Copying them into locals would let `turnCapacity()` read a stale value and log the same capacity twice. Every other reassigned binding the derivation finds gets the same treatment.
- **Observation factory.** `options.beginObservation` allocates request order for both status reads and credential commands. Both services receive the same factory, and each keeps when it allocates, when it awaits persistence and when it rechecks its deadline.
- **Failure contract.** Each greeting refusal stays thrown from the function that throws it today. The handler's `catch` destroys the socket, and no other caller acts on a greeting refusal. The absent-service answers differ per service and stay so, in the order outdated, unreachable, unavailable:

  | Service | Outdated | VM unreachable | Connected, no peer |
  | --- | --- | --- | --- |
  | Status | `'guest_outdated'` | `'vm_unreachable'` (`!vmReachable()`) | `'service_unavailable'` |
  | Catalogue | `failure: 'guest_outdated'` | `failure: 'vm_unreachable'` (`connected.size === 0`) | `failure: 'unavailable'` |
  | Command | `outcome: 'guest_outdated'` | `outcome: 'vm_unreachable'` (`!vmReachable()`) | `outcome: 'service_unavailable'` |
- **Detached callbacks.** `confirmReaped`, `credentialCommand`, `driver` and `turnCapacity` are passed around detached by the worker. They stay callable without `this`.
- **Lifetimes.** State is created when `startSessionBridge` runs, cleared per socket on close and ended by `close()`, which aborts `lifetime` and `closing`, destroys every transport and closes the front server, as today.

### Derived, not planned

The design does not list each moved body's inputs, line numbers, timers, types or tests: two review rounds showed such lists go stale or miss entries. Each PR's first task derives them from the code at its base with tools, and records them in `notes.md` before any code moves:

- free variables and reassigned bindings of each moved body (`pnpm typecheck:intake` after a trial move, plus a search for assignments to closure `let`s);
- throws and the callers that act on them, listeners registered and their order;
- runtime imports and importers (the import graph), checked against the dependency direction;
- timer calls (`tooling/clock/timer-audits.cjs`) and the `clock-rule.json` entries they need, per file;
- test obligations (`pnpm test:obligations`), used only to decide registrations: register what a new file owes, never an entry it does not owe;
- the tests that reach each moved file: the closure of the runtime import graph over test entry points, plus a search for tests that launch the moved code in a process (worker, guest or CLI entry points). The obligations register records chosen evidence only, so it does not list every reaching test.

A PR stops and returns to design when the derivation finds a dependency that would go upward or form a cycle, a reassigned binding read by more than one unit, an invariant above that a move would change, or a refusal whose order or state would change.

### Alternatives considered

- **A smaller split: the three guest services only.** PR-A alone (limits, peers, the three services and `serviceProvider`), leaving turn lanes and turn running in `coordinator.ts`. The services are where the churn in this file comes from, they have no reassigned bindings, and their traps are known (observation factory, absent answers). Turn admission holds the reservation order, the reassigned memory bindings, probe state shared with reap proofs, and helpers that close over turn state, and BI-034 PR-C2 and BI-077's bridge retirement PR are about to change it. **Recommended**, with turn lanes and turn running reconsidered once those land. Not decided: it is an open question for Mitch.
- **Applying the smaller option, if Mitch chooses it.** The edits are mechanical:
  - `tasks.md`:
    - remove tasks 2 and 3, their task-map rows, and PR-B's and PR-C's rows in the delivery map;
    - PR-Z then waits for PR-A only;
    - task 1's scope gains the doc updates task 3 holds today: `intake-server/src/agents/ARCHITECTURE.md`, `worker.md` and `credentials.md` where they describe the service code, and `docs/tech-debt.md`'s "Most-changed large files" entry, which then says the guest services are split and turn lanes and turn running remain in `coordinator.ts`. Task 1's verification adds `pnpm docs:check`.
  - `design.md`:
    - drop the `lane-routing.ts`, `turn-lanes.ts` and `turn-run.ts` rows, and leave `greeting.ts` holding `serviceProvider` only;
    - shorten the dependency direction to coordinator → services → peers → limits;
    - drop the greeting-order and reassigned-bindings invariants, whose code then stays unmoved in `coordinator.ts`;
    - drop the PR-B and PR-C test bullets, and the `agent-turn`, `agent-raw-output`, `agent-web-tools` and `agent-cancel-recover` core flows;
    - in the ordering risks, drop BI-011 PR-C and PR-F, BI-077, BI-034 and BI-032;
    - record the decision under "Risks and open decisions".
  - `proposal.md`: limit scope and impact to limits, peers and the three services, list turn lanes and turn running as non-goals for this change, and record the decision.
  - `.openspec.yaml`: size M, conditions "PR-A can start now", and the intent narrowed to the three guest services. Also update `README.md`.
  - `notes.md`: record the decision under "Changes to the plan".
- **Split by protocol layer** (front, TLS admission, framing, services). Rejected: the churn comes from changes to one service at a time.
- **One shared `ServicePool`.** Rejected: the three allowances differ, and making them uniform would change which connection is refused at the limit.
- **Rewriting every body onto instance fields.** Rejected: it turns every line into written code. Bodies move verbatim, except the reassigned bindings above.

## State, authority and failure behavior

No persisted state is added or changed, so no field lifecycle table is needed. In-memory state moves owner as the module table says, with the lifetimes above.

Authority stays where it is: only a paired, authorised guest whose greeting passes the checks is admitted; only a turn connection started from a lane offer and naming that lane is a turn peer; a lost connection is never evidence of exit (`confirmReaped` still requires `worker_removed`).

## Verification strategy

The functional suites that reach the coordinator run unchanged on each PR. Each PR's derivation task lists them from the import graph and the process-launch search. They include both `shared-vm-raw-output.functional.test.ts` files: `src/agents/` for record storage and redaction, and `src/agents/shared-vm/` for the trailer protocol.

New unit tests are colocated with each new module and run in the unit project, with in-process fake guests speaking `Frames` over loopback TCP and the installed manual clock:

- PR-A: `serviceProvider` in `greeting.test.ts`; admission at each allowance, the absent answers, outdated marks set and cleared, and close cleanup for each service and `BridgePeers`.
- PR-B: the dispatch table in `greeting.test.ts`. In `turn-lanes.test.ts`, a hand-written table of turn greetings with the refusal expected and whether the socket still holds its reserved place before it closes, including a wrong-protocol greeting at full capacity. Also a turn connection admitted only from its own offer, and the capacity sequence 1, 3, 1 from repeated memory reports.
- PR-C: `turn-run.ts`'s composition with fake turn lanes.

A real pairing needs `openssl` in a child process, so TLS composition stays covered by functional tests. `coordinator.ts` keeps its unit-test gap entry.

Locally each PR runs the fast suite, `pnpm typecheck:intake`, `pnpm lint:readability`, `pnpm format:check`, `pnpm test:obligations`, the clock audit, and the functional files its derivation lists, through `pnpm db:intake test:files`. Full tiers run in CI.

Core flows touched: none in behaviour. Their registered flow tests are the evidence, unchanged:

- `agent-turn`, `agent-raw-output` and `agent-web-tools` for PR-C;
- `settings-agents` for PR-A;
- `agent-cancel-recover` for PR-B.

## Migration, rollout and recovery

No migration, deployment step or data change. The guest image is unchanged, so no runner image refresh is needed. Rolling back is reverting the PR.

## Risks and open decisions

- **Ordering against other changes.**
  - PR-A can start now.
  - PR-B waits for BI-011 PR-C (the lane family rule feeding `noteOutdatedLane`), BI-011 PR-F (the plain provider route) and BI-077's bridge retirement PR, which removes the `none none plain` relay lane.
  - PR-C waits for BI-077's bridge retirement PR, which removes the synthetic path in `runTurn` and the guest's synthetic turn, and for BI-011 PR-F.
  - BI-034 PR-C1 changes the turn greeting's capability parsing (PR-B). BI-034 PR-C2 changes admission and `runTurn` (PR-B and PR-C).
  - BI-032 task 6 changes `readProbeAnswer`, which `runTurn` calls (PR-C).
  - Whichever lands second rebases. If one is being implemented when the matching PR starts, let it merge first.
- **Hidden ordering in the closure.** The invariants above and each PR's derivation are the guard, with the lane sequence test and the functional suites.
- **Open question for Mitch:** keep the full split, or take the smaller option (PR-A only), as recommended under Alternatives.
- **Decided (Mitch, 2026-12-22):** priority Medium.
