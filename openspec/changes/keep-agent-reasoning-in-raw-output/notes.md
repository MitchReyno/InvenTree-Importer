# Implementation notes

Planning only so far: the plan PR is in review. PR-A, PR-B and PR-Z remain.

## Changes to the plan

None yet.

## Unexpected challenges

None yet.

## Decisions made during implementation

None yet.

## Plan review

Scope: the four raw output requirements in the delta, the budget measure and limits, the reasoning rule, compatibility with older guests, coordinators and stored rows, and the delivery map. Non-goals: the proposal's. A blocking finding is one where the plan, as written, would ship a defect a real operator or turn reaches in normal use, a requirement sentence that says more or less than the code will do, or a task that can't deliver its acceptance.

### Adversarial pass (2026-12-11, before round 1)

Tried the spec audit's 16 findings against the draft delta, older builds' records against the new contract, the tail against the ring and the backstop, and each scenario's numbers against the limits. Found and fixed:

- The contract's stderr limit, counted as stored bytes at 64 KiB, would reject an older build's full 64 KiB of stderr, whose newlines escape to two bytes each: a dropped VM trailer or an unreadable stored row in ordinary use. The contract limits are now the larger of the new budget and the old limit's escaped worst case (stdout 1,536 KiB, stderr 384 KiB, `CAPTURE_MAX_BYTES` 2 MiB).
- The ring's 4,096-line cap would stop a 1 MiB tail at about 256 bytes a line; raised to 16,384 lines.
- The 500 ms finalize backstop and trailer wait were sized for a 224 KiB tail; PR-A measures first and stops for a decision if finalization takes more than half the backstop.
- "A first line larger than the head" needed enough later lines to fill the tail; "Escaped text is counted as stored" now states the 1,088 KiB bound.
- The audit's defect F2 is #713, fixed in PR-A; R2 is deliberate (code comment), so only its wording changes.
