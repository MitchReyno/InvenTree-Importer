# Design assessment

## Context and grounding

The [proposal](proposal.md) describes the closure. The [agent runtime boundary](../../../intake-server/src/agents/ARCHITECTURE.md#shared-vm-session-driver) and [worker setup](../../../intake-server/src/agents/worker.md#shared-vm-session-driver) describe what the coordinator guarantees: one TLS server for paired guests, lane offers from relays on a TCP front, per-service allowances, and turn admission bound to an offer.
None of those guarantees change. This is a nontrivial refactor because the four services share connection bookkeeping and `connected`, which the status, catalogue and command answers all read. `vmMemory` is turn state: `noteMemory` sets it from a turn greeting and `turnCapacity()` reads it.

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
- **Failure contract.** Each greeting refusal stays thrown at the same logical check, in the same order relative to the state changes around it, and still reaches the TLS handler's existing `catch`. A throw written inline in the handler today (for example `runner_capacity` and `runner_protocol_mismatch`) may move into `admitTurn` or a service's `admit` together with its check; no refusal becomes a returned value or is caught on the way. The handler's `catch` destroys the socket, and no other caller acts on a greeting refusal. The absent-service answers differ per service and stay so, in the order outdated, unreachable, unavailable:

  | Service | Outdated | VM unreachable | Connected, no peer |
  | --- | --- | --- | --- |
  | Status | `'guest_outdated'` | `'vm_unreachable'` (`!vmReachable()`) | `'service_unavailable'` |
  | Catalogue | `failure: 'guest_outdated'` | `failure: 'vm_unreachable'` (`connected.size === 0`) | `failure: 'unavailable'` |
  | Command | `outcome: 'guest_outdated'` | `outcome: 'vm_unreachable'` (`!vmReachable()`) | `outcome: 'service_unavailable'` |
- **Detached callbacks.** The worker detaches `confirmReaped`, `credentialCommand` (as `send`), `driver` and `turnCapacity` from the returned object. It calls `providerStatus` and `modelCatalog` through the object, but a functional test detaches `providerStatus`. All six stay callable without `this`. The returned object binds each service function to its service, so a class method is never copied onto the bridge unbound.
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
- **Applying the smaller option, if Mitch chooses it.** Every edit, by file. `<date>` is the decision date.
  - `design.md`:
    - Goals: the first bullet names the limits, the peer bookkeeping and the three guest services as separate modules, and says turn admission, the turn lanes and turn running stay in `coordinator.ts`.
    - Module owners: drop the `lane-routing.ts`, `turn-lanes.ts` and `turn-run.ts` rows; `greeting.ts` owns `serviceProvider` only (PR A); the `coordinator.ts` row also lists, unmoved, the greeting dispatch and turn admission, the front server, lane offers, the idle pool, turn lanes, probes, reap proofs, the VM memory report, `runTurn` and the `driver`.
    - Dependency direction: coordinator → services → peers → limits; greeting imports nothing from the bridge.
    - Invariants: drop "Greeting order and reservation" and "Reassigned bindings". Close cleanup adds that `coordinator.ts` keeps the turn sets and registers their deletions in the same listener. Failure contract: the turn refusals inline in the handler stay there; only a service refusal may move, into the service's `admit`. Detached callbacks: `credentialCommand`, `providerStatus` and `modelCatalog` now come from service objects; `confirmReaped`, `driver` and `turnCapacity` are unmoved.
    - Derived, not planned: "each PR" becomes PR-A; the stop condition's "reassigned binding read by more than one unit" becomes "a reassigned binding a service would need".
    - Alternatives: replace this bullet and the smaller-option bullet with one recording the full split as deferred, with the reasons now given for the smaller option, to be reconsidered as a new change once BI-034 PR-C2 and BI-077's bridge retirement PR land. "Bodies move verbatim, except the reassigned bindings above" loses its exception.
    - Verification: PR-A only. The suites named are the provider-status, model-catalogue, credential-command and policy files; drop the PR-B and PR-C unit-test bullets; core flows are `settings-agents` only.
    - Risks: ordering says PR-A can start now and that BI-011, BI-077, BI-034 and BI-032 change only code this change no longer moves; the hidden-ordering guard is PR-A's derivation and the service suites; the open question becomes the decision.
  - `proposal.md`:
    - Intended outcome: the three services are units, the limits and peer bookkeeping are owned once, the returned object is unchanged; no "short composition"; turn admission, lanes and running stay in the closure.
    - Related changes: BI-011's bullet keeps only PR-A. BI-077, BI-011 PR-C and PR-F, BI-034 and BI-032 become one bullet on the turn side this change no longer moves. BI-036's bullet says this change leaves that code in place, not that BI-036 builds on a turn-lane unit.
    - Current behaviour: "Code other changes will change" adds that this is why only the services move.
    - Scope: the first in-scope bullet names the limits, peers and three services; the docs bullet adds `docs/tech-debt.md`. Non-goals add turn admission, greeting dispatch, turn lanes, `runTurn` and the `driver`; `noteOutdatedLane` stays unchanged, and `refuseOutdatedPeer` keeps its place, refusal and order while its state update calls the service's `markOutdated`.
    - Impact: ordering is PR-A only.
    - Open decisions: the open item becomes the decision; drop the stale BI-077 and BI-011 prerequisites from the priority decision; drop the BI-011 PR-F assumption.
  - `tasks.md`:
    - Plan context: related changes keep BI-011 PR-A, and list the rest as the turn side's dependencies; drop BI-036.
    - Task map: remove tasks 2 and 3; renumber the archive task to 2, waiting for PR-A.
    - Delivery map: remove PR-B and PR-C. PR-A's gates are the functional files task 1.1 derives plus the docs check. PR-Z covers task 2 and waits for PR-A.
    - Task 1: the turn sets stay in the closure, with `coordinator.ts` registering their cleanup in the same listener (no "until PR-B"); the scope adds the `ARCHITECTURE.md`, `worker.md`, `credentials.md` and `docs/tech-debt.md` updates; verification adds `pnpm docs:check`; 1.3 adds the doc updates; 1.4 checks moved bodies are unchanged, with no exemption.
    - Remove sections 2 and 3; the archive section becomes section 2 with boxes 2.1 to 2.3 and prerequisites "task 1 complete and PR-A merged".
  - `.openspec.yaml`: size M with a matching comment; conditions say PR-A can start now and the turn side is out of scope until BI-034 PR-C2 and BI-077's bridge retirement PR land; the intent names the limits, peers and three services.
  - `README.md`: the summary and status say the same.
  - `notes.md`: one entry under "Changes to the plan" recording the decision.
  - `docs/tech-debt.md`: the "Most-changed large files" entry sizes `bi-078` M and says the turn lanes and turn running stay in `coordinator.ts` until those changes land.
- **Split by protocol layer** (front, TLS admission, framing, services). Rejected: the churn comes from changes to one service at a time.
- **One shared `ServicePool`.** Rejected: the three allowances are equal (two connections per provider) but counted differently. Status counts admitted sockets, the catalogue counts idle peers plus borrowed reads, and commands count idle peers plus a reservation flag. Making the counting uniform would change which connection is refused at the limit.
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
