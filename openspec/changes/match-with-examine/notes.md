# Implementation notes

Planned in the plan PR; no delivery PR has merged yet.

## Changes to the plan

None yet.

## Unexpected challenges

None yet.

## Decisions made during implementation

- **2026-12-10T19:33+11:00, planning:** The board's open question 2 (can a finished Examine session be woken by the operator's reply?) is settled by the code: the wake sweep resumes `finished` sessions with unread inbox items, covered by `tests/pg/stage-outputs.test.ts`. No new wake path is planned.
- **2026-12-10T19:33+11:00, planning:** "Provisional" is a flag on a decided answer, not a new lot state, so `matchSettled`, holds and counts from BI-022 PR-G2b need no change (BI-022 D9). Rejected: a `provisional` state, which every gate and count would have to learn.

## Open items

- PM-1 to PM-4 (proposal, "Open decisions for Mitch") await Mitch before the first delivery PR.
- `processing-match` exists only as BI-022's delta; this change's sync waits for BI-022's archive (tasks, plan context).
