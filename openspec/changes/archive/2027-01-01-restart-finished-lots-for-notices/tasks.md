# Implementation and delivery tasks

## Plan context

- Change name: `restart-finished-lots-for-notices`.
- Related changes: [`show-outputs-that-still-count`](../2027-01-01-show-outputs-that-still-count/) merges first, as a restarted lot relies on it to keep showing its outputs.
- Artifacts: [proposal](proposal.md), [design](design.md) and the delta specs under `specs/`.
- Reuse decision: the claim sweep, the failed group's requeue, `wakingInboxItem` and Start fresh.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`.

## Task map and dependencies

| Task | Type             | Outcome                              | Prerequisites |
| ---- | ---------------- | ------------------------------------ | ------------- |
| 1    | Behaviour        | A notice starts a finished lot again | #1703 merged  |
| 2    | Sync and archive | Specs synced and change archived     | PR-A merged   |

## PR delivery map

| Bundle | Outcome and included work               | Task/checklist coverage | Why this boundary is sensible                      | Prerequisites and merge order | Base, branch and subject                                                                                                                               | Verification and merge gates                       |
| ------ | --------------------------------------- | ----------------------- | -------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| PR-A   | The pass, its limit and Start fresh     | Task 1                  | Restarting without the limit could repeat for ever | #1703                         | Base `main`; branch `fix/restart-finished-lots-for-notices`; subject `fix(restart-finished-lots-for-notices): start a finished lot again for a notice` | Checks in task 1, exact-head review, CI green      |
| PR-Z   | Sync delta specs and archive the change | Task 2                  | Closes the change once the work has merged         | PR-A merged                   | Base `main`; branch `docs/restart-finished-lots-for-notices-archive`; subject `docs(restart-finished-lots-for-notices): sync specs and archive`        | Overlap check, strict validation, review, CI green |

## 1. Start a finished lot again for a notice

- PR delivery: PR-A.

- Outcome: a notice to a lot that a failed session had finished, whose output is no longer in force, reaches a new session or leaves the lot Failed.

- Scope and approach: `intake-server/src/processing/` (`lot-claim`, `lot-work`, `start-fresh-eligibility` and their repositories), as DA-1 to DA-6 say.

- Prerequisites: [#1703](https://github.com/MitchReyno/InvenTree-Importer/pull/1703) (`show-outputs-that-still-count`) has merged.

- Acceptance: the scenarios of the delta spec.

- TDD approach: the new PostgreSQL cases fail without the pass, because the lot stays on its failed attempt.

- Verification: `lot-claim.service.inputs.integration.test.ts`, `lot-claim.service.notices.integration.test.ts` with its `intake/finished-lot-notices` sequence, `lot-work.service.test.ts`, `lot-claim.service.test.ts`, `start-fresh-eligibility.service.test.ts` and the `intake/dropped-finished-work` sequence.

- Risks and decisions: see the design's risks.

- [x] 1.1 Add failing cases for notices that take the output out of force, and a case that others leave the lot alone.

- [x] 1.2 Find and queue the lots in the claim pass, with the limit.

- [x] 1.3 Let Start fresh take a lot its failed session finished.

- [x] 1.4 Add the seeded sequence test.

- [x] 1.5 Update the Processing architecture guide and remove the code’s open-issue marker for #1604.

- [x] 1.6 Check that a lot fits a session before queueing it, and mark it Failed on its attempt when it doesn't.

- [x] 1.7 Measure a lot for Start fresh and for the pass by the same rule as its claim, group included.

- [x] 1.8 Leave a finished lot Done on its attempt while its input can't be sealed, look at it again only when something may have changed, and check in the sequence that no step hides a lot or loses a notice.

- [x] 1.9 Decide whether an output is in force by the rule Processing shows it with.

- [x] 1.10 Ask only about the newest output, and check in the sequence that Processing keeps showing the outputs that count through the restart.

## 2. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: delta specs are merged into the main specs and the change is archived.

- Prerequisites: PR-A has merged.

- Verification: `pnpm openspec:overlap --change restart-finished-lots-for-notices`, strict validation and no unchecked box.

- [x] 2.1 Reconcile `tasks.md` so every box outside this task is checked.

- [x] 2.2 Run `pnpm openspec:overlap --change restart-finished-lots-for-notices`, then sync the delta specs into the main specs.

- [x] 2.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup`.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`.
