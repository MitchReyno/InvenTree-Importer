# Implementation and delivery tasks

## Plan context

- Change name: `apply-what-was-previewed`.
- Related changes: none.
- Artifacts: [proposal](proposal.md), [design](design.md) and the delta spec under `specs/`.
- Reuse decision: the impact that `operatorImpact` already measures.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`.

## Task map and dependencies

| Task | Type             | Outcome                             | Prerequisites |
| ---- | ---------------- | ----------------------------------- | ------------- |
| 1    | Behaviour        | A change does what its preview said | None          |
| 2    | Sync and archive | Specs synced and change archived    | PR-A merged   |

## PR delivery map

| Bundle | Outcome and included work               | Task/checklist coverage | Why this boundary is sensible              | Prerequisites and merge order | Base, branch and subject                                                                                                             | Verification and merge gates                       |
| ------ | --------------------------------------- | ----------------------- | ------------------------------------------ | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| PR-A   | #1769                                   | Task 1                  | One contract change and its two sides      | None                          | Base `main`; branch `fix/apply-what-was-previewed`; subject `fix(apply-what-was-previewed): apply a change only as it was previewed` | Checks in task 1, exact-head review, CI green      |
| PR-Z   | Sync delta specs and archive the change | Task 2                  | Closes the change once the work has merged | PR-A merged                   | Base `main`; branch `docs/apply-what-was-previewed-archive`; subject `docs(apply-what-was-previewed): sync specs and archive`        | Overlap check, strict validation, review, CI green |

## 1. Apply a change only as it was previewed

- PR delivery: PR-A.

- Outcome: an apply that would do anything its preview didn't say is refused, and Review previews it again.

- Scope and approach: `contracts/src/operator-review.ts`, `intake-server/src/operator-review/` and `frontend/src/operator/`, as DR-1 to DR-4 say.

- Prerequisites: None.

- Acceptance: the scenarios of the `capture-records` delta spec.

- TDD approach: a lot marked reviewed between the preview and the apply.

- Verification: unit, contract, page and seeded tests, and the PostgreSQL test files that send these commands.

- Risks and decisions: see the design.

- [x] 1.1 Require the impact on an apply, and raise the client level.

- [x] 1.2 Refuse an apply whose impact has changed.

- [x] 1.3 Preview again in Review after that refusal.

- [x] 1.4 Add reviews to the seeded test, between steps and during calls.

- [x] 1.5 Send tests' applies as the page does, from a preview.

## 2. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: delta specs are merged into the main specs and the change is archived.

- Prerequisites: PR-A has merged.

- Verification: `pnpm openspec:overlap --change apply-what-was-previewed`, strict validation and no unchecked box.

- [ ] 2.1 Reconcile `tasks.md` so every box outside this task is checked.

- [ ] 2.2 Run `pnpm openspec:overlap --change apply-what-was-previewed`, then sync the delta specs into the main specs.

- [ ] 2.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup`.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`.
