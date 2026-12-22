# Implementation notes

Planning only; no PR has been delivered yet.

## Changes to the plan

- **2026-12-22T23:39+11:00, planning:** Reordered the PRs after Mitch's decisions on BI-011. PR-A is now peers and the three services, which no pending change touches. PR-B (greeting and turn lanes) waits for BI-011 PR-C and PR-F; PR-C (one turn) waits for BI-077. `noteOutdatedLane` and `refuseOutdatedPeer` now move instead of being expected deleted. Updated the proposal, design, tasks, README and `.openspec.yaml`.
- **2026-12-23T00:30+11:00, review round 1:** Added the design's "Moved-code contracts" (inputs and shared state, failure contract, dependency direction, order, registries) for every unit. Corrected the absent-service answers per service, the timers claim, BI-077's role (its bridge PR before PR-B and PR-C), BI-034 (PR-C1 and PR-C2) and BI-032 task 6 (`readProbeAnswer`, inside PR-C's `runTurn`). Added `testedBy` entries for `turn-run.ts` and `turn-lanes.ts`. Size stays L.

## Unexpected challenges

None.

## Decisions made during implementation

None yet. Mitch decided (2026-12-22) that priority is Medium.

## Open items

None.

## Pre-review adversarial pass

- **2026-12-22T23:39+11:00, planning, on main `765e9c8a` merged:**
  - Re-measured `coordinator.ts` after #1144: 1,922 lines; the closure spans 252–1761, with 28 maps and sets and 38 top-level bindings. Updated every cited line, including the TODO lines and the greeting dispatch, close listener, service and turn ranges.
  - Checked every moved symbol and every named functional test file exists. `markOutdated`, `classifyGreeting` and the `bridge/` files are new names this plan introduces.
  - Checked that each PR stands alone. Before PR-B, the turn sets still in the closure register their own cleanup with `BridgePeers`, so close order is unchanged. Recorded this in task 1.
  - Fixed one artifact disagreement: the proposal still said unit tests run over loopback TLS, while the design says plain TCP.
- **2026-12-23T00:30+11:00, after review round 1, aimed at inputs, failures, dependencies and order:**
  - Re-read every `admit*` body. `socket.setTimeout(0)` is not the first statement: it follows the provider check, capacity refusal and set additions. Corrected design D to keep the whole statement order, so a refused admission still leaves the greeting timeout armed.
  - Found `serviceProvider`, a pure helper used by all three services and by `refuseOutdatedPeer`. Left in the coordinator, it would make PR-A's services import upward. It now moves first into `bridge/greeting.ts` (design C, task 1).
  - Found `options.commandAvailable`, called at the end of command admission. Added it to the command row of design A.
  - Checked that `refuseOutdatedPeer` writes each service's outdated mark only through `markOutdated`, and that the catalogue answer reads `connected.size`, not `vmReachable()`.

## Review rounds

- **Round 1, Codex, on `2bf05460`:** 10 blocking and 5 non-blocking findings across the four changes. This change's:
  - **Finding 1 (blocking, valid):** the absent-service answers differ per service. Fixed in design B, with a table per service.
  - **Finding 11 (non-blocking, valid):** the five native socket timeouts and their `clock-rule.json` entry. Fixed in design E and tasks 1.3 and 2.3.
  - **Finding 15 (non-blocking, valid):** BI-077, BI-034 and BI-032 overlaps and the `testedBy` entries. Fixed.
  - Rejected: none.
