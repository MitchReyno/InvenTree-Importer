# Implementation notes

Planning only; no PR has been delivered yet.

## Changes to the plan

- **2026-12-22T23:39+11:00, planning:** Named BI-011 PR-G as the change that removes the runner's `/6` opening branches, and recorded Mitch's decision on priority (Medium).

## Unexpected challenges

None.

## Decisions made during implementation

None yet.

## Open items

None.

## Pre-review adversarial pass

- **2026-12-22T23:39+11:00, planning, on main `765e9c8a` merged:**
  - #1144 and #1145 did not change `session-runner.service.ts` or `session-worker-main.ts`, so the cited lines hold: `runSessionTurn` at 869–1571, `main` at 181–661 and 14 environment reads.
  - PR-A and PR-B touch different files and test sets, so either can land first.
