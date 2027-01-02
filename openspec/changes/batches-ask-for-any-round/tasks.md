# Implementation and delivery tasks

## Plan context

- Change name: `batches-ask-for-any-round` (appears in every delivering branch and commit/PR subject).
- Related changes: see [the proposal](proposal.md#change-identity-and-linked-items).
- Artifacts: [proposal.md](proposal.md), [design.md](design.md) and the spec deltas for [changes-commit](specs/changes-commit/spec.md) and [header-workflow-status](specs/header-workflow-status/spec.md).
- Reuse decision: existing helpers, no package.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                                 | Prerequisites         |
| ---- | ---------------- | ------------------------------------------------------- | --------------------- |
| 1    | Fix              | The Batches page asks for any round that needs somebody | None                  |
| 2    | Sync and archive | Specs synced and change archived                        | Every other PR merged |

## PR delivery map

| Bundle | Outcome and included work                               | Task/checklist coverage | Why this boundary is sensible                        | Prerequisites and merge order       | Base, branch and subject                                                                                                           | Verification and merge gates                                                              |
| ------ | ------------------------------------------------------- | ----------------------- | ---------------------------------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| PR-A   | The read, the pill and their tests                      | 1                       | One small behaviour                                  | `record-step-done-by-hand` archived | Base `main`; branch `fix/batches-ask-for-any-round`; subject `fix(batches-ask-for-any-round): say what any round of a batch needs` | Independent review of the exact head, CI green                                            |
| PR-Z   | Sync delta specs into main specs and archive the change | 2                       | Closes the change once all delivered work has merged | PR-A                                | Base `main`; branch `docs/batches-ask-for-any-round-archive`; subject `docs(batches-ask-for-any-round): sync specs and archive`    | Overlap check, strict validation, no unchecked box, CI green; post-merge checkout cleanup |

## 1. Say what any round needs

- PR delivery: PR-A.

- Outcome: a batch whose earlier round still needs somebody says so in the list, and isn't called complete.

- Scope and approach: [design.md](design.md).

- Prerequisites: None.

- Acceptance: the scenarios in both spec deltas.

- TDD approach: the two-round PostgreSQL test fails while only the latest round is read.

- Verification: the contract, unit, component and PostgreSQL files touched, `pnpm contracts:check`, typecheck, lint and build. CI runs the full tiers.

- Risks and decisions: the cost of reading every round, measured before review.

- [x] 1.1 Contracts: the batch's need and the order.

- [x] 1.2 The read, with the two-round test and the pages compared.

- [x] 1.3 The pill and the bar.

- [x] 1.4 Measure the list for a batch with many rounds.

## 2. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`.

- Prerequisites: every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change batches-ask-for-any-round`, strict validation, no unchecked box in the PR head's `tasks.md`.

- [ ] 2.1 Reconcile `tasks.md` so every box outside this task is checked.

- [ ] 2.2 Run the overlap check, then sync the delta specs into the main specs.

- [ ] 2.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup`.
