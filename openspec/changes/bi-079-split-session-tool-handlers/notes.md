# Implementation notes

Planning only; no PR has been delivered yet.

## Changes to the plan

- **2026-12-22T23:39+11:00, planning:** Named BI-011 PR-G as the `/6` removal that PR-B and PR-C wait for. PR-A waits only for BI-077 and moves its four `/6` comparisons unchanged. Recorded Mitch's decisions: keep the planned order after BI-071, BI-072 and `revalidate-stale-lots-in-session`, and priority Medium.

## Unexpected challenges

None.

## Decisions made during implementation

None yet.

## Open items

None.

## Pre-review adversarial pass

- **2026-12-22T23:39+11:00, planning, on main `765e9c8a` merged:**
  - #1144 and #1145 did not change `handlers.service.ts`, so its counts hold: 3,532 lines, 82 top-level functions and 23 `/7` comparisons. Of those comparisons, 4 sit in PR-A's code (lines 430, 984, 2571 and 2596).
  - Found and fixed one inconsistency: the proposal said PR-A waits for the `/6` removal, but the tasks did not. PR-A does not wait.
  - Checked that every cited test file and core-flow path exists.
