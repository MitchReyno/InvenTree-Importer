# Implementation and delivery tasks

## Plan context

- Change name: `same-change-per-step`.
- Related changes: `round-asks-while-needed` (archived).
- Artifacts: [proposal](proposal.md), [design](design.md) and the delta specs under `specs/`.
- Reuse decision: existing confirmations, selections, lineage and claims.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`.

## Task map and dependencies

| Task | Type             | Outcome                                   | Prerequisites |
| ---- | ---------------- | ----------------------------------------- | ------------- |
| 1    | Behaviour        | A step ends when nobody wants that change | None          |
| 2    | Sync and archive | Specs synced and change archived          | PR-A merged   |

## PR delivery map

| Bundle | Outcome and included work               | Task/checklist coverage | Why this boundary is sensible              | Prerequisites and merge order | Base, branch and subject                                                                                                        | Verification and merge gates                       |
| ------ | --------------------------------------- | ----------------------- | ------------------------------------------ | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| PR-A   | #1717 and the rest of #1505             | Task 1                  | Both need the same definition of a change  | None                          | Base `main`; branch `feat/same-change-per-step-2`; subject `feat(same-change-per-step): ask only for changes a lot still wants` | Checks in task 1, exact-head review, CI green      |
| PR-Z   | Sync delta specs and archive the change | Task 2                  | Closes the change once the work has merged | PR-A merged                   | Base `main`; branch `docs/same-change-per-step-archive`; subject `docs(same-change-per-step): sync specs and archive`           | Overlap check, strict validation, review, CI green |

## 1. End a step when nobody wants that change

- PR delivery: PR-A.

- Outcome: a round asks about a change only while a lot still wants exactly that one and no later round was approved to make it.

- Scope and approach: `intake-server/src/review/`, reads in `capture/` and `media/`, `contracts/src/effects.ts` and the frontend's Changes, as DR-1 to DR-5 say.

- Prerequisites: None.

- Acceptance: the scenarios of the `changes-commit` delta spec.

- TDD approach: the cleared change and #1717's two lots first, which fail on `main`.

- Verification: the tests the design names.

- Risks and decisions: see the design.

- [x] 1.1 Say what each kind of step writes, where and for whom, and use it to match a later round.

- [x] 1.2 Work out which lots still want a step, following split and merged lots.

- [x] 1.3 End a step by the order in DR-3, and judge an order's steps as before (DR-5).

- [x] 1.4 Send the lots and read only them in Added.

- [x] 1.5 Clear and choose a change again in the seeded sequences.

- [x] 1.6 Update the claims guide.

## 2. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: delta specs are merged into the main specs and the change is archived.

- Prerequisites: PR-A has merged.

- Verification: `pnpm openspec:overlap --change same-change-per-step`, strict validation and no unchecked box.

- [x] 2.1 Reconcile `tasks.md` so every box outside this task is checked.

- [x] 2.2 Run `pnpm openspec:overlap --change same-change-per-step`, then sync the delta specs into the main specs.

- [x] 2.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup`.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`.
