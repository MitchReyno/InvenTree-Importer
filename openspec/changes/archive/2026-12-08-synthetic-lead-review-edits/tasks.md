# Implementation and delivery tasks

## Plan context

- **Plan:** [proposal](proposal.md) and [design](design.md). No main spec changes (`skip_specs: true`), no reuse candidate and no BI entry.
- **Change name:** `synthetic-lead-review-edits`, on branch `fix/synthetic-lead-review-edits`.

## Completion and commit ordering

Check each box when its work is verified, and commit it with that work. Review, publication, CI and merge stay unchecked until they happen.

## Task map and dependencies

There are two tasks with no dependency between them. Both change `synthetic-lead.ts`, so they ship in one PR.

## PR delivery map

| Bundle | Outcome and included work | Task/checklist coverage | Why this boundary is sensible | Prerequisites and merge order | Base, branch and subject | Verification and merge gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-A | The lead re-plans after `stale` and cites only active members | Tasks 1–2 | One module, one review context | None | `interactive-app`, `fix/synthetic-lead-review-edits`, `fix(synthetic-lead-review-edits): …` | Fast, PG and process tiers; clean independent review; green CI |

## 1. Re-plan a stale `propose_lot`

- **PR delivery:** PR-A.
- **Outcome:** a `stale` reply no longer gives up the group.
- **Scope and approach:** `readBatchLots` keeps each lot's `observation_ids` and `retired`. Forming retries a stale call on a fresh read, as set out in the design.
- **Prerequisites:** None.
- **Acceptance:**
  - A stale reply followed by success forms the lot within the turn, on the fresh revision.
  - A stale reply for a lot the re-read shows retired forms a new lot instead.
  - A group still stale after the budget fails the turn with `synthetic_examination_incomplete`, and a replacement attempt places it.
- **TDD approach:** the regressions fail against the current lead, which marks the group unformed.
- **Verification:**
  - `node --import tsx --test tests/synthetic-lead.test.ts`
  - `pnpm -C intake-server test`
  - typecheck and lint
- **Risks and decisions:** None.

- [x] 1.1 Confirm the `stale` reply shape and the lot fields `read_batch` returns.
- [x] 1.2 RED: add the three regressions and see them fail.
- [x] 1.3 GREEN: re-plan on `stale` within the budget.
- [x] 1.4 Verify, then mutation-check each regression.

## 2. Cite only active members

- **PR delivery:** PR-A.
- **Outcome:** identities never cite suggested-only observations.
- **Scope and approach:**
  - Publication intersects unpublished observations with the lot's `observation_ids` from the fresh read.
- **Prerequisites:** None.
- **Acceptance:**
  - A fully suggested group publishes no identity.
  - A partial suggestion cites only the members that joined.
- **TDD approach:** the regressions fail against the current lead, which cites every observation.
- **Verification:** as for task 1.
- **Risks and decisions:** None.

- [x] 2.1 Confirm the partial-suggestion behaviour in `proposeLot`.
- [x] 2.2 RED: add both regressions and see them fail.
- [x] 2.3 GREEN: cite members only.
- [x] 2.4 Verify, then mutation-check each regression.

## Delivery evidence and lifecycle follow-up

- [x] Run the PG and process tiers on the candidate commit.
- [x] Run independent review rounds until one finds nothing new; fix each round's findings. Stopped after 15 rounds by the user's decision; round 15's two important findings moved to a follow-up PR.
- [x] Open the PR against `interactive-app`, with no reviewers.
- [x] CI green.
- [x] Merged.
