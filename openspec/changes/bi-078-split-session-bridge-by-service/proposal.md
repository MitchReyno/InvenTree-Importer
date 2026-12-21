# Change proposal

## Problem and intended outcome

`startSessionBridge` in `intake-server/src/agents/shared-vm/coordinator.ts` is one closure from line 264 to line 1778 of a 1,934-line file (measured on `main` at `cac75cfa`, 2026-12-22).
It declares 28 `Map`, `Set`, `WeakMap` and `WeakSet` values and 38 top-level `const` and `let` bindings, and runs four guest services through one TLS server: agent turns (lane offers, guest starts, the idle pool, `runTurn`), provider status, the model catalogue and credential commands.
Every inner function can read and change any of that state, so a reader has to hold the whole closure in mind to know what one service touches. The file had 51 commits in the three months to 2026-12-22, tied with `session-worker-main.ts` and `main.ts` for the most of any intake-server source file.
The [shared code guidelines](../../../CODE_GUIDELINES.md#readable-typescript) ask for extraction by responsibility "without line quotas or helpers that hide state in closures".

The outcome is that each guest service is its own unit with named state and explicit inputs, the shared parts (pairing, the front TCP server, greeting admission, peer bookkeeping) are each owned once, and `startSessionBridge` becomes a short composition that returns the same object it returns today.
Behaviour does not change: the same frames, limits, deadlines, refusal codes, log events and timing events, in the same order.

## Change identity and linked items

- Canonical change name: `bi-078-split-session-bridge-by-service`, used in the directory, every delivering branch and every commit and PR subject.
- Related changes:
  - [`bi-077-move-agent-profiles-to-stage-inputs`](../bi-077-move-agent-profiles-to-stage-inputs/) (BI-077, a brief) retires `shared-vm-agent/1` and moves the synthetic bridge route to `/7`, which its brief expects to change photo delivery through `coordinator.ts`.
  - [`bi-011-remove-unused-legacy-code`](../bi-011-remove-unused-legacy-code/) (BI-011, a brief) replaces `LEGACY_SERVICE_PROTOCOLS` and the other legacy guest-protocol lists with one rule per protocol family, and removes guards for outdated VM images.
  - [`bi-034-catch-version-skew-early`](../bi-034-catch-version-skew-early/) (BI-034) PR-C changes turn-greeting admission (a manifest capability map); [`bi-032-name-agent-failure-causes`](../bi-032-name-agent-failure-causes/) (BI-032) task 6 changes probe decoding in the coordinator.
  - [`bi-036-prepared-vm-guests`](../bi-036-prepared-vm-guests/) (BI-036) would keep an idle guest per route in the coordinator; it builds more easily on the turn-lane unit this change creates.
  - The sibling refactors planned with this one: [`bi-079-split-session-tool-handlers`](../bi-079-split-session-tool-handlers/), [`bi-080-split-session-turn-and-worker-start`](../bi-080-split-session-turn-and-worker-start/) and [`bi-081-split-processing-workspace-batch-and-app`](../bi-081-split-processing-workspace-batch-and-app/).

## Current behavior and evidence

- **One closure, four services.** Greeting dispatch at `coordinator.ts:321–455` admits a status, catalogue or command peer (`admitStatusPeer`, `admitCatalogPeer`, `admitCommandPeer`, lines 537–576) or checks a turn greeting and adds it to the idle pool. Status reads (`providerStatus`, `readProvider`, `sharedRead`, lines 865–1058), catalogue reads (`modelCatalog`, lines 748–863) and credential commands (`credentialCommand`, `exchangeCommand`, lines 589–746) each keep per-provider peer maps and borrowed counters declared at the top or between functions (`commandBorrowed` at line 586, `catalogBorrowed` at 745, `reads` at 987).
- **Turn lanes.** The front TCP server (`front`, line 1167) sniffs each connection (`sniff`, 1070–1125): a TLS handshake goes to the TLS server, a relay's lane offer goes to `LaneOffers` (`lane-offers.ts`). `demand`, `startGuest`, `leaveLane`, `turnConnection`, `enterStartup`, `probeConnections` and `confirmReaped` (1127–1383) find or start a guest for a waiter; `runTurn` (1384–1749) runs one turn over its MCP client.
- **Shared state across services.** `connected` decides `vmReachable()`, which status, catalogue and command answers read. `vmMemory` is set from a turn greeting and read by `turnCapacity()`. The `close` listener at lines 330–344 clears every service's sets.
- **Open TODOs that must travel with their code:** `TODO(#476)` (line 588), `TODO(#1002)` (636), `TODO(#999)` (724, 959, 1002), `TODO(#806)` (1265), `TODO(#1000)` (1304), `TODO(#441)` (1737).
- **Tests that pin the behaviour today** are functional, because they start guest processes: `coordinator.deadlines`, `coordinator.turn-capacity`, `shared-vm-provider-status`, `model-catalog`, `shared-vm-credential-command`, `shared-vm-lanes`, `shared-vm-lane-sequence`, `shared-vm-turn-end`, `shared-vm-raw-output`, `shared-vm-policy`, `shared-vm-deliveries`, `shared-vm-tool-images` and `shared-vm-synthetic-failure` beside the coordinator, plus `concurrent-relay-turns`, `shared-vm-terminal`, `stale-slots` and `stage-profile-vm` under `src/agents/`, and `tests/agents/shared-vm-cancellation` and `shared-vm-tools`.
  `coordinator.ts` is on the unit-test gap list (`tooling/test-obligations/gaps.txt`).
- **Code other changes will delete.** `LEGACY_SERVICE_PROTOCOLS` with `refuseOutdatedPeer` (BI-011's guest-protocol rule), the outdated-lane reports for relays and guests from before lanes were bound (`noteOutdatedLane`, `runner_lane_outdated`, BI-011's outdated VM image guards) and the `plain` lane route used by `shared-vm-agent/1` (BI-077) sit inside the closure.

## Scope and non-goals

In scope:

- Move each guest service, the turn lanes and the shared admission and peer bookkeeping out of the closure into its own module under `intake-server/src/agents/shared-vm/bridge/`, each with its state as named fields and its dependencies as constructor arguments.
- Keep `startSessionBridge`'s signature, options and returned object unchanged, so `session-worker-main.ts`, the test support modules (`tests/support/vm-hops.ts`, `vm-lanes.ts`, `guest-turn.ts`, `vm-smoke-world.ts`) and every test keep their calls.
- Ship colocated unit tests for each new unit (loopback TLS sockets with in-process fake guests, the installed test clock) and fill `coordinator.ts`'s unit-test gap.
- Update the docs that name moved functions (`intake-server/src/agents/ARCHITECTURE.md` names `confirmReaped` in `shared-vm/coordinator.ts`; `intake-server/src/agents/worker.md` and `credentials.md` describe the coordinator).

Non-goals:

- Any behaviour change: frame shapes, deadlines, limits, refusal codes, log and timing events, lane selection and order all stay. Fixing the moved TODOs is not in scope; each stays at its new site with its ID.
- The guest side (`guest-main.ts`, `tool-worker.ts`, the relay in `tooling/deployment/bridge/`), `credential-main.ts`, `catalog-main.ts`, and `turns/` beyond imports.
- Removing legacy protocols or lane guards: BI-011 and BI-077 own that, and this change starts after they land.
- Prepared guests (BI-036) and manifest capability admission (BI-034).

Behaviour preserving, so the change declares `skip_specs: true` and has no spec delta.

## Reuse and dependency assessment

| Option and relevant version                                       | Goal fit and strengths                                                                                                   | Limitations, risks and total adoption cost                                                                       | Primary evidence and date checked                                                                         | Unknowns / proof of fit                                                   |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Split by service into classes in the existing stack (recommended) | Names each service's state and lifetime; follows the repo's existing class units (`LaneOffers`, `StartupGate`, `Frames`) | Many call sites change from closure variables to fields, which counts as written code for the coverage rule      | `lane-offers.ts`, `startup-gate.ts`, `frames.ts`; `docs/test-obligations.md` written-line rules, 2026-12-22 | Whether every unit can be unit-tested on loopback TLS without a child     |
| A generic connection or service framework (an RPC or pool library) | Could replace the hand-written peer pools                                                                               | Changes wire behaviour and timing the guests depend on; a new dependency for a behaviour-preserving refactor | Not pursued: the guest protocol is custom framing (`frames.ts`), not a protocol such a library speaks      | Not applicable                                                            |
| Keep one closure and add comments or regions                     | No risk of behaviour change                                                                                              | Leaves all state visible to every function; does not fill the unit-test gap                                     | `CODE_GUIDELINES.md` "Readable TypeScript"                                                                | Not applicable                                                            |

No external package is relevant: the work moves existing code. The recommended direction reuses the shared-VM folder's own pattern of small classes with explicit state.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. `skip_specs: true`: the change is a behaviour-preserving refactor, which the [planning guide](../../schemas/bench-intake/guides/planning.md#behavioral-delta-specs) allows to declare no spec delta.

## Impact and dependencies

- **Code:** `intake-server/src/agents/shared-vm/coordinator.ts` and new files under `intake-server/src/agents/shared-vm/bridge/`. Importers of `coordinator.ts` keep their imports.
- **Docs:** `intake-server/src/agents/ARCHITECTURE.md`, `worker.md` and `credentials.md` where they name moved functions; `docs/tech-debt.md`.
- **State:** none persisted. In-memory state moves between modules; the design lists each item's new owner.
- **Ordering:** starts after BI-077 merges and after BI-011's guest-protocol and outdated-image removals merge; coordinates with BI-034 PR-C and BI-032 task 6 (see the design).

## Open decisions and assumptions

- **Assumption:** after BI-077 and BI-011, the `plain` lane route, the legacy service lists and the outdated-lane reports are gone or reduced to one family rule. If BI-011's guest-protocol part is delayed, PR-A can still land and later bundles move whatever remains, as the design's ordering section says.
- **Open (for Mitch):** priority. Proposed as Medium: the file has the most churn, but no defect depends on the split.
