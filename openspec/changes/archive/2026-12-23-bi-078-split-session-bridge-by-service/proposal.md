# Change proposal

## Problem and intended outcome

`startSessionBridge` in `intake-server/src/agents/shared-vm/coordinator.ts` is one closure from line 252 to line 1761 of a 1,922-line file (measured on `main` at `765e9c8a`, 2026-12-22, after BI-011 PR-A moved the outdated-protocol lists into `shared-vm/guest-services.ts`).
It creates about thirty `Map`, `Set`, `WeakMap` and `WeakSet` values and 38 top-level `const` and `let` bindings, and runs four guest services through one TLS server: agent turns (lane offers, guest starts, the idle pool, `runTurn`), provider status, the model catalogue and credential commands.
Every inner function can read and change any of that state, so a reader has to hold the whole closure in mind to know what one service touches. The file had 52 commits in the three months to 2026-12-22, one more than `session-worker-main.ts` and `main.ts` (51 each), the most of any intake-server source file.
The [shared code guidelines](../../../../CODE_GUIDELINES.md#readable-typescript) ask for extraction by responsibility "without line quotas or helpers that hide state in closures".

The outcome is that the status, catalogue and command services are each their own unit with named state and explicit inputs, the limits and peer bookkeeping they share are owned once, and `startSessionBridge` returns the same object it returns today. Turn admission, the turn lanes and turn running stay in the closure for now (Mitch, 2026-12-23).
Behaviour does not change: the same frames, limits, deadlines, refusal codes, log events and timing events, in the same order.

## Change identity and linked items

- Canonical change name: `bi-078-split-session-bridge-by-service`, used in the directory, every delivering branch and every commit and PR subject.
- Related changes:
  - [`bi-011-remove-unused-legacy-code`](../2027-01-02-bi-011-remove-unused-legacy-code/) (BI-011): its PR-A (merged as #1144) put the outdated-protocol rule and the `GuestService` type in `shared-vm/guest-services.ts`, leaving `refuseOutdatedPeer` in the closure, where it stays.
  - The turn side this change no longer moves: [`bi-077-move-agent-profiles-to-stage-inputs`](../2026-12-24-bi-077-move-agent-profiles-to-stage-inputs/) (BI-077) retires the synthetic bridge, BI-011 PR-C and PR-F change the lane rule and the plain route, [`bi-034-catch-version-skew-early`](../../bi-034-catch-version-skew-early/) (BI-034) PR-C1 and PR-C2 change turn-greeting parsing and admission, and [`bi-032-name-agent-failure-causes`](../2026-12-27-bi-032-name-agent-failure-causes/) (BI-032) task 6 changes `readProbeAnswer`. A later split of the turn side waits for them.
  - [`bi-036-prepared-vm-guests`](../../bi-036-prepared-vm-guests/) (BI-036) would keep an idle guest per route in the coordinator; this change leaves that code in place.
  - The sibling refactors planned with this one: [`bi-079-split-session-tool-handlers`](../../bi-079-split-session-tool-handlers/) and [`bi-081-split-processing-workspace-batch-and-app`](../2027-01-02-bi-081-split-processing-workspace-batch-and-app/). A third, `bi-080-split-session-turn-and-worker-start`, was cancelled and folded into [`bi-031-explicit-agent-turn-state`](../2026-12-27-bi-031-explicit-agent-turn-state/) as an optional task.

## Current behavior and evidence

- **One closure, four services.** Greeting dispatch at `coordinator.ts:340–440` refuses an outdated service greeting through `outdatedGuestService` and `refuseOutdatedPeer`, admits a status, catalogue or command peer (`admitStatusPeer`, `admitCatalogPeer`, `admitCommandPeer`, lines 525–565), or checks a turn greeting and adds it to the idle pool. Status reads (`providerStatus`, `readProvider`, `sharedRead`, lines 853–1047), catalogue reads (`modelCatalog`, lines 733–852) and credential commands (`credentialCommand`, `exchangeCommand`, lines 571–732) each keep per-provider peer maps and borrowed counters declared between functions (`commandBorrowed` at line 571, `catalogBorrowed` at 733, the status `borrowed` at 864, `reads` at 975).
- **Turn lanes.** The front TCP server (`front`, line 1155) sniffs each connection (`sniff`, 1058–1114): a TLS handshake goes to the TLS server, a relay's lane offer goes to `LaneOffers` (`lane-offers.ts`). `demand`, `startGuest`, `leaveLane`, `turnConnection`, `enterStartup`, `probeConnections` and `confirmReaped` (1115–1371) find or start a guest for a waiter; `runTurn` (1372–1737) runs one turn over its MCP client.
- **Shared state across services.** `connected` decides `vmReachable()`, which the status and command answers read; the catalogue reads `connected.size` directly. `vmMemory` is set from a turn greeting and read by `turnCapacity()`. The `close` listener at lines 321–335 clears every service's sets.
- **Open TODOs that must travel with their code:** `TODO(#476)` (line 576), `TODO(#1002)` (624), `TODO(#999)` (712, 947, 990), the one for #806 (1253, since fixed), `TODO(#1000)` (1292), `TODO` for #441 (1725).
- **Tests that pin the behaviour today** are functional, because they start guest processes: `coordinator.deadlines`, `coordinator.turn-capacity`, `shared-vm-provider-status`, `model-catalog`, `shared-vm-credential-command`, `shared-vm-lanes`, `shared-vm-lane-sequence`, `shared-vm-turn-end`, `shared-vm-raw-output`, `shared-vm-policy`, `shared-vm-deliveries`, `shared-vm-tool-images` and `shared-vm-synthetic-failure` beside the coordinator, plus `concurrent-relay-turns`, `shared-vm-terminal`, `stale-slots` and `stage-profile-vm` under `src/agents/`, and `tests/agents/shared-vm-cancellation` and `shared-vm-tools`.
  `coordinator.ts` is on the unit-test gap list (`tooling/test-obligations/gaps.txt`).
- **Code other changes will change.** The plain lane route (BI-011 PR-F) runs through turn admission, lanes and `runTurn`; the lane-offer version check that feeds `noteOutdatedLane` changes in BI-011 PR-C; BI-077's bridge retirement PR removes the synthetic path in `runTurn` and the `none none plain` relay lane. The service units are untouched by all three, which is why this change moves only them.

## Scope and non-goals

In scope:

- Move the limits, the peer bookkeeping and the status, catalogue and command services out of the closure into their own modules under `intake-server/src/agents/shared-vm/bridge/`, each with its state as named fields and its dependencies as constructor arguments.
- Keep `startSessionBridge`'s signature, options and returned object unchanged, so `session-worker-main.ts`, the test support modules (`tests/support/vm-hops.ts`, `vm-lanes.ts`, `guest-turn.ts`, `vm-smoke-world.ts`) and every test keep their calls.
- Ship colocated unit tests for each new unit (in-process fake guests over plain loopback TCP, the installed test clock). `coordinator.ts` keeps its gap entry for the TLS composition, which only functional tests can reach (design, verification).
- Update the docs that describe the moved service code (`intake-server/src/agents/ARCHITECTURE.md`, `worker.md` and `credentials.md`) and [#1190](https://github.com/MitchReyno/InvenTree-Importer/issues/1190).

Non-goals:

- Any behaviour change: frame shapes, deadlines, limits, refusal codes, log and timing events, lane selection and order all stay. Fixing the moved TODOs is not in scope; each stays at its new site with its ID.
- The guest side (`guest-main.ts`, `tool-worker.ts`, the relay in `tooling/deployment/bridge/`), `credential-main.ts`, `catalog-main.ts`, and `turns/` beyond imports.
- Turn admission, greeting dispatch, the turn lanes, `runTurn` and the `driver`: they stay in `coordinator.ts`, to be reconsidered once BI-034 PR-C2 and BI-077's bridge retirement PR land.
- Removing the plain route or changing outdated-version rules: BI-011 owns those. `noteOutdatedLane` stays unchanged; `refuseOutdatedPeer` keeps its place, refusal and order while its state update calls the service's `markOutdated`.
- Prepared guests (BI-036) and manifest capability admission (BI-034).

Behaviour preserving, so the change declares `skip_specs: true` and has no spec delta.

## Reuse and dependency assessment

| Option and relevant version                                        | Goal fit and strengths                                                                                                   | Limitations, risks and total adoption cost                                                                   | Primary evidence and date checked                                                                           | Unknowns / proof of fit                                               |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Split by service into classes in the existing stack (recommended)  | Names each service's state and lifetime; follows the repo's existing class units (`LaneOffers`, `StartupGate`, `Frames`) | Many call sites change from closure variables to fields, which counts as written code for the coverage rule  | `lane-offers.ts`, `startup-gate.ts`, `frames.ts`; `docs/test-obligations.md` written-line rules, 2026-12-22 | Whether every unit can be unit-tested on loopback TCP without a child |
| A generic connection or service framework (an RPC or pool library) | Could replace the hand-written peer pools                                                                                | Changes wire behaviour and timing the guests depend on; a new dependency for a behaviour-preserving refactor | Not pursued: the guest protocol is custom framing (`frames.ts`), not a protocol such a library speaks       | Not applicable                                                        |
| Keep one closure and add comments or regions                       | No risk of behaviour change                                                                                              | Leaves all state visible to every function; does not fill the unit-test gap                                  | `CODE_GUIDELINES.md` "Readable TypeScript"                                                                  | Not applicable                                                        |

No external package is relevant: the work moves existing code. The recommended direction reuses the shared-VM folder's own pattern of small classes with explicit state.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. `skip_specs: true`: the change is a behaviour-preserving refactor, which the [planning guide](../../../schemas/bench-intake/guides/planning.md#behavioral-delta-specs) allows to declare no spec delta.

## Impact and dependencies

- **Code:** `intake-server/src/agents/shared-vm/coordinator.ts` and new files under `intake-server/src/agents/shared-vm/bridge/`. Importers of `coordinator.ts` keep their imports.
- **Docs:** `intake-server/src/agents/ARCHITECTURE.md`, `worker.md` and `credentials.md` where they name moved functions.
- **State:** none persisted. In-memory state moves between modules; the design lists each item's new owner.
- **Ordering:** PR-A (peers and services) can start now; no pending change touches the service code.

## Open decisions and assumptions

- **Decided (Mitch, 2026-12-23):** the smaller option, PR-A only (limits, peers and the three guest services). Turn lanes and turn running are reconsidered once BI-034 PR-C2 and BI-077's bridge retirement PR have landed (design, Alternatives).
- **Decided (Mitch, 2026-12-22):** priority Medium.
