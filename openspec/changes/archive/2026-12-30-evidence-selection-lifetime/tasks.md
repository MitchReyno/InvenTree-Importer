# Implementation and delivery tasks

## Plan context

- Change name: `evidence-selection-lifetime`.
- Related changes: `large-batch-limits`.
- Artifacts: [proposal](proposal.md), [design](design.md) and the `capture-grouped-evidence` delta spec.
- Reuse decision: existing hooks and the sequence harness.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`.

## Task map and dependencies

| Task | Type             | Outcome                              | Prerequisites |
| ---- | ---------------- | ------------------------------------ | ------------- |
| 1    | Fix              | A selection and Undo follow one rule | None          |
| 2    | Sync and archive | Specs synced and change archived     | PR-A merged   |

## PR delivery map

| Bundle | Outcome and included work                   | Task/checklist coverage | Why this boundary is sensible              | Prerequisites and merge order | Base, branch and subject                                                                                                                     | Verification and merge gates                                                     |
| ------ | ------------------------------------------- | ----------------------- | ------------------------------------------ | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| PR-A   | The selection rule and Undo                 | Task 1                  | The cases share one state                  | None                          | Base `main`; branch `fix/evidence-selection-lifetime`; subject `fix(evidence-selection-lifetime): keep a selection at what the operator saw` | Touched tests, review of the exact head, CI green                                |
| PR-Z   | Sync the delta specs and archive the change | Task 2                  | Closes the change once the work has merged | PR-A merged                   | Base `main`; branch `docs/evidence-selection-lifetime-archive`; subject `docs(evidence-selection-lifetime): sync specs and archive`          | Overlap check, strict validation, review, CI green; checkout cleanup after merge |

## 1. One rule for the selection and Undo

- PR delivery: PR-A.

- Outcome: the four cases in the proposal can't occur.

- Scope and approach: `useEvidenceWorkspace.ts` and `MediaWorkspace.tsx`, as DL-1 to DL-4 say.

- Prerequisites: None.

- Acceptance: the scenarios of the delta spec.

- TDD approach: the sequence test first, failing on the current code.

- Verification: the tests the design names, type-check and frontend lint.

- Risks and decisions: see the design.

- [x] 1.1 Write the sequence test and see it fail on the current code.

- [x] 1.2 Hold the selection as one value with one writer.

- [x] 1.3 Send Undo at the revision its move made.

- [x] 1.4 Add a regression for each case, and remove the TODO for #1678.

## 2. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: delta specs are merged into the main specs and the change is archived.

- Prerequisites: PR-A has merged.

- Verification: `pnpm openspec:overlap --change evidence-selection-lifetime`, strict validation and no unchecked box.

- [x] 2.1 Reconcile `tasks.md` so every box outside this task is checked.

- [x] 2.2 Run `pnpm openspec:overlap --change evidence-selection-lifetime`, then sync the delta specs into the main specs.

- [x] 2.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup`.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`.
