# Implementation and delivery tasks

## Plan context

- Change name: `record-step-done-by-hand` (appears in every delivering branch and commit/PR subject).
- Related changes: see [the proposal](proposal.md#change-identity-and-linked-items).
- Artifacts: [proposal.md](proposal.md), [design.md](design.md) and the spec delta for [changes-commit](specs/changes-commit/spec.md).
- Reuse decision: existing patterns, no package.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                       | Prerequisites         |
| ---- | ---------------- | --------------------------------------------- | --------------------- |
| 1    | Feature          | A step to do by hand can be answered in Added | None                  |
| 2    | Sync and archive | Specs synced and change archived              | Every other PR merged |

## PR delivery map

| Bundle | Outcome and included work                                       | Task/checklist coverage | Why this boundary is sensible                                                    | Prerequisites and merge order | Base, branch and subject                                                                                                                | Verification and merge gates                                                              |
| ------ | --------------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| PR-A   | The stored answer, its command, its effect on a round and Added | 1                       | The answer is useless without its page, and the page needs the server's own rule | None                          | Base `main`; branch `feat/record-step-done-by-hand`; subject `feat(record-step-done-by-hand): record that a step was done in InvenTree` | Independent review of the exact head, CI green                                            |
| PR-Z   | Sync delta specs into main specs and archive the change         | 2                       | Closes the change once all delivered work has merged                             | PR-A                          | Base `main`; branch `docs/record-step-done-by-hand-archive`; subject `docs(record-step-done-by-hand): sync specs and archive`           | Overlap check, strict validation, no unchecked box, CI green; post-merge checkout cleanup |

## 1. Answer a step to do by hand

- PR delivery: PR-A.

- Outcome: the operator can say a step was done in InvenTree, or that there is nothing to do, and take that back.

- Scope and approach: [design.md](design.md). Contracts, `intake-server/src/review/hand-records.*`, `hand-answers.ts` (the rule), `record-by-hand.service.ts` (the command), `round-outcomes.service.ts`, `runs.service.ts`, and Added.

- Prerequisites: None.

- Acceptance: every scenario in the spec delta.

- TDD approach: the offer, the command and the random-order test fail before the server knows the answer.

- Verification: the unit files touched, `pnpm db:intake test:files` for the PostgreSQL files touched, `pnpm contracts:check`, typecheck, lint and build. CI runs the full tiers.

- Risks and decisions: an answer must never hide another step. The random-order test checks that after every step.

- [x] 1.1 Contracts: the two fields, the command, `roundNeed`, and client level 31.

- [x] 1.2 Migration, ownership, grants and repository.

- [x] 1.3 The rule (when an answer can be given, and when one counts) and the command, with unit and PostgreSQL tests.

- [x] 1.4 The random-order test gives and takes back answers, between turns and between the calls of a dispatch.

- [x] 1.5 Added offers the answers, shows the one given and takes it back.

- [x] 1.6 Update the claims guide, and mark #1702 as fixed in the PR.

## 2. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`.

- Prerequisites: every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change record-step-done-by-hand`, strict validation, no unchecked box in the PR head's `tasks.md`.

- [ ] 2.1 Reconcile `tasks.md` so every box outside this task is checked.

- [ ] 2.2 Run the overlap check, then sync the delta specs into the main specs.

- [ ] 2.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup`.
