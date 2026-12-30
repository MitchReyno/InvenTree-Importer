# Implementation and delivery tasks

## Plan context

- Change name: `large-batch-limits`.
- Related changes: None.
- Artifacts: [proposal](proposal.md), [design](design.md) and the delta specs under `specs/`.
- Reuse decision: the idempotency record, the read transaction and Review's blocking issues.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`.

## Task map and dependencies

| Task | Type             | Outcome                            | Prerequisites |
| ---- | ---------------- | ---------------------------------- | ------------- |
| 1    | Behaviour        | Limits block only what passes them | None          |
| 2    | Sync and archive | Specs synced and change archived   | PR-A merged   |

## PR delivery map

| Bundle | Outcome and included work               | Task/checklist coverage | Why this boundary is sensible              | Prerequisites and merge order | Base, branch and subject                                                                                              | Verification and merge gates                       |
| ------ | --------------------------------------- | ----------------------- | ------------------------------------------ | ----------------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| PR-A   | The three limits                        | Task 1                  | They share one rule and one receipt helper | None                          | Base `main`; branch `fix/large-batch-limits`; subject `fix(large-batch-limits): keep a large batch open and editable` | Checks in task 1, exact-head review, CI green      |
| PR-Z   | Sync delta specs and archive the change | Task 2                  | Closes the change once the work has merged | PR-A merged                   | Base `main`; branch `docs/large-batch-limits-archive`; subject `docs(large-batch-limits): sync specs and archive`     | Overlap check, strict validation, review, CI green |

## 1. Block only what passes a limit

- PR delivery: PR-A.

- Outcome: Review opens and media edits save however large the batch is, and a Part or lot over its limit says so.

- Scope and approach: `intake-server/src/review/media/`, `media/edit.service.ts`, `operator-review/`, `db/answered-by-read.ts`, `processing/unreadable-batches.ts` and the frontend's evidence selection and problem links, as DL-1 to DL-4 say.

- Prerequisites: None.

- Acceptance: the scenarios of the `review-workspace`, `capture-grouped-evidence` and `capture-batch-settings` delta specs.

- TDD approach: a failing regression for each limit first.

- Verification: the tests the design names, `problem-actions.test.ts` and `unreadable-batches.test.ts`.

- Risks and decisions: see the design.

- [x] 1.1 Reproduce each limit with a failing test.

- [x] 1.2 Turn a subject's media limit into a blocking issue that names it.

- [x] 1.3 Retain a receipt for media edits, dismissals and instructions.

- [x] 1.4 Drop the review's byte limit and the two codes that can no longer occur.

- [x] 1.5 Keep a selection, and a draft waiting behind a retried save, at the revision its own command made, and let files deleted elsewhere leave the selection.

- [x] 1.6 Update the architecture and media guides.

## 2. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: delta specs are merged into the main specs and the change is archived.

- Prerequisites: PR-A has merged.

- Verification: `pnpm openspec:overlap --change large-batch-limits`, strict validation and no unchecked box.

- [ ] 2.1 Reconcile `tasks.md` so every box outside this task is checked.

- [ ] 2.2 Run `pnpm openspec:overlap --change large-batch-limits`, then sync the delta specs into the main specs.

- [ ] 2.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup`.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`.
