# Implementation and delivery tasks

## Plan context

- Change name: `round-asks-while-needed`.
- Related changes: `bi-043-import-parity-with-cli` (archived).
- Artifacts: [proposal](proposal.md), [design](design.md) and the delta specs under `specs/`.
- Reuse decision: the shared rule in `contracts/src/run-outcome.ts` and the claims reader.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`.

## Task map and dependencies

| Task | Type             | Outcome                                          | Prerequisites |
| ---- | ---------------- | ------------------------------------------------ | ------------- |
| 1    | Behaviour        | A round asks only while there is something to do | None          |
| 2    | Sync and archive | Specs synced and change archived                 | PR-A merged   |

## PR delivery map

| Bundle | Outcome and included work               | Task/checklist coverage | Why this boundary is sensible              | Prerequisites and merge order | Base, branch and subject                                                                                                                | Verification and merge gates                       |
| ------ | --------------------------------------- | ----------------------- | ------------------------------------------ | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| PR-A   | The four issues                         | Task 1                  | They share one rule and its readers        | None                          | Base `main`; branch `fix/round-asks-while-needed`; subject `fix(round-asks-while-needed): ask only while there is something left to do` | Checks in task 1, exact-head review, CI green      |
| PR-Z   | Sync delta specs and archive the change | Task 2                  | Closes the change once the work has merged | PR-A merged                   | Base `main`; branch `docs/round-asks-while-needed-archive`; subject `docs(round-asks-while-needed): sync specs and archive`             | Overlap check, strict validation, review, CI green |

## 1. Ask only while there is something left to do

- PR delivery: PR-A.

- Outcome: attention, the header, Batches and Added agree on what a round needs, and a by-hand step links to InvenTree.

- Scope and approach: `contracts/src/run-outcome.ts`, `intake-server/src/review/`, `attention/` and `header/`, and the frontend's header, Batches and Changes, as DR-1 to DR-5 say.

- Prerequisites: None.

- Acceptance: the scenarios of the `changes-commit` and `header-workflow-status` delta specs.

- TDD approach: failing regressions for the kept, cleared, excluded and never-queued rounds first.

- Verification: the tests the design names.

- Risks and decisions: see the design.

- [x] 1.1 Reproduce the kept, cleared and excluded rounds with failing tests.

- [x] 1.2 Give what a round needs from one rule, and which unmade steps need nobody.

- [x] 1.3 Read it in attention, the header and Batches.

- [x] 1.4 Link a by-hand step to its record in InvenTree.

- [x] 1.5 Check the rule after every step of the seeded sequences.

- [x] 1.6 Update the claims guide.

## 2. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: delta specs are merged into the main specs and the change is archived.

- Prerequisites: PR-A has merged.

- Verification: `pnpm openspec:overlap --change round-asks-while-needed`, strict validation and no unchecked box.

- [ ] 2.1 Reconcile `tasks.md` so every box outside this task is checked.

- [ ] 2.2 Run `pnpm openspec:overlap --change round-asks-while-needed`, then sync the delta specs into the main specs.

- [ ] 2.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup`.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`.
