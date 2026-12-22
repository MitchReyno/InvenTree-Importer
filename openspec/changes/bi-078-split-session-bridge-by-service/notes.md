# Implementation notes

Planning only; no PR has been delivered yet.

## Changes to the plan

- **2026-12-22T23:39+11:00, planning:** Reordered the PRs after Mitch's decisions on BI-011. PR-A is now peers and the three services, which no pending change touches. PR-B (greeting and turn lanes) waits for BI-011 PR-C and PR-F; PR-C (one turn) waits for BI-077. `noteOutdatedLane` and `refuseOutdatedPeer` now move instead of being expected deleted. Updated the proposal, design, tasks, README and `.openspec.yaml`.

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
