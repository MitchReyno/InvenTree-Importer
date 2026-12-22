# Implementation notes

Planning only; no PR has been delivered yet.

## Changes to the plan

- **2026-12-22T23:39+11:00, planning:** Named BI-011 PR-G as the change that removes the runner's `/6` opening branches, and recorded Mitch's decision on priority (Medium).
- **2026-12-23T00:30+11:00, review round 1:** Shrank the change to two extractions: the claim with its bounded wait, and `readSessionWorkerConfig(env)` over `main`'s first block.
  - Dropped `TurnProgress`, the controls and teardown step, the settlement step and `main`'s phases (design, "Dropped extractions"). BI-031 still owns the turn's end.
  - Corrected BI-077's role: its bridge PR edits the claim, its cutover PR the host-key predicate, and the startup pairing check stays.
  - Size L to S.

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
- **2026-12-23T00:30+11:00, after review round 1, aimed at inputs, failures, dependencies and order:**
  - Listed every value the claim reads. They are `deps.pool`, `deps.fence`, `deps.turnCapacity`, `deps.host`, five `deps.config` fields and `attemptId`. None is shared mutable state with the rest of the turn.
  - Listed its three throws and that they reach the caller unchanged.
  - Confirmed the wait reads the worker `signal`, not the turn's controller, which does not exist yet.
  - Checked the config block's order. `rawOutputEvents.enable()` runs first and the first pool opens at 204. Later environment reads (206, 225, 229, 342) stay, so the first failure is unchanged.
  - Checked that `vmBridgeConfiguration` has one caller, so it moves with the block.

## Review rounds

- **Round 1, Codex, on `2bf05460`:** this change's findings:
  - **Finding 5 (blocking, valid):** classification would run after teardown. Fixed by leaving the turn's end inline for BI-031.
  - **Finding 6 (blocking, valid):** one teardown step would collapse two listener lifetimes (`discardRawOutput` outlives the stop listener until capture ends). Fixed by keeping them inline.
  - **Finding 7 (blocking, valid):** the step signatures omitted the worker `signal` for the slot wait, the turn's controller for the send gate, and readers of `TurnProgress` (`delivered` at 1133–1157, `accepted` and `groupDelivery` in settlement). Fixed: the claim's wait takes `signal` explicitly; the send gate and `TurnProgress` were dropped.
  - **Finding 8 (blocking, valid):** `main`'s phases share 16 `let` bindings, one `drivingTurns()` tracker, `ownerLost` and a writer assigned after launch. Fixed by dropping the phases.
  - **Finding 15 (non-blocking, valid):** BI-077's role, and the `evidenceImageMode` import shared with BI-079. Fixed.
  - Rejected: none.
