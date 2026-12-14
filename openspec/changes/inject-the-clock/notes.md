# Implementation notes

In progress: PR-A (tasks 1 to 3) is being implemented. Tasks 4 to 10 remain.

## Changes to the plan

None.

## Unexpected challenges

None.

## Decisions made during implementation

- **2026-12-15T01:18+11:00, task 1 (PR-A):** `capturedClock()` also binds `setTimeout` and `clearTimeout` for its `after`, so a subject built before `t.mock.timers` keeps real timers as well as real readings. Rejected: delegating `after` to `systemClock`, which would follow a later timer mock while the readings did not.
- **2026-12-15T01:18+11:00, task 1 (PR-A):** the doubles' tests are `tests/app/clocks.test.ts`, registered as `outside-src`, since their subject is `tests/support/clocks.ts`. `systemClock`'s are beside it in `src/time/clock.test.ts`.

## Open items

- #481 and #508 stay open; this change converts their files without fixing them. #481 is owned by BI-062.
- Deferred limits owned by BI-062 (`monotonic-deadlines-and-clock-timers`): wall-clock deadlines still follow clock steps, and a manual clock does not drive timers.
