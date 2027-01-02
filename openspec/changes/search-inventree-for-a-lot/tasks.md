# Implementation and delivery tasks

## Plan context

- Change name: `search-inventree-for-a-lot` (appears in every delivering branch and commit/PR subject).
- Related changes: see [the proposal](proposal.md#change-identity-and-linked-items).
- Artifacts: [proposal.md](proposal.md), [design.md](design.md) and the delta for [capture-reference-selection](specs/capture-reference-selection/spec.md).
- Reuse decision: no package. The catalogue routes and the shared picker are reused.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type                          | Outcome                          | Prerequisites |                                                                            |   |                                           |      |                                                                                                                                                           |                                                  |
| ---- | ----------------------------- | -------------------------------- | ------------- | -------------------------------------------------------------------------- | - | ----------------------------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| 1    | Server, contract and frontend | The pickers search InvenTree     | None          |                                                                            |   |                                           |      |                                                                                                                                                           |                                                  |
| 2    | Sync and archive              | Specs synced and change archived | PR-A          | This plan, Parts in the catalogue routes and the five pickers. Fixes #1850 | 1 | The route has no other user, and is small | None | Base `main`; branch `fix/search-inventree-for-a-lot`; subject `fix(search-inventree-for-a-lot): search InvenTree for a lot's Part, location and supplier` | The checks named below, review, full tiers in CI |

## PR delivery map

| Bundle | Outcome and included work                                                                                                 | Task/checklist coverage | Why this boundary is sensible                        | Prerequisites and merge order | Base, branch and subject                                                                                                                                  | Verification and merge gates                                                                                                |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ---------------------------------------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | This plan, Parts in the catalogue routes and the five pickers. Fixes #1850                                                | 1                       | The route has no other user, and is small            | None                          | Base `main`; branch `fix/search-inventree-for-a-lot`; subject `fix(search-inventree-for-a-lot): search InvenTree for a lot's Part, location and supplier` | The checks named below, review, full tiers in CI                                                                            |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | 2                       | Closes the change once all delivered work has merged | PR-A merged                   | Base `main`; branch `docs/search-inventree-for-a-lot-archive`; subject `docs(search-inventree-for-a-lot): sync specs and archive`                         | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge |

## 1. Search for a lot's records

- PR delivery: PR-A.

- Outcome: a lot's Part, location and supplier can be found by name in a batch that has read none.

- Scope and approach: [the design](design.md). `contracts/src/catalogue.ts`, `intake-server/src/capture/catalogue.ts`, `intake-server/src/inventory/transport.ts`, `RecordPicker.tsx`, `record-options.ts`, `useReferenceMatches.ts`, and the three fields that use the picker.

- Prerequisites: None.

- Acceptance: the `capture-reference-selection` delta.

- TDD approach: RED cases in each field for a record the batch doesn't hold. They fail because the list is empty.

- Verification: the touched unit, component and PostgreSQL files, `pnpm contracts:check`, `pnpm typecheck`, `pnpm lint:frontend`, `pnpm lint:readability`, `pnpm lint:tests`, `pnpm test:obligations`, `pnpm build`, and a keyboard check in a headless browser against the mock.

- Risks and decisions: None.

- [x] 1.1 RED then GREEN: serve Parts from the catalogue routes.

- [x] 1.2 RED then GREEN: use the picker in the three fields, and hold each form while a pick is read.

- [x] 1.3 Check by keyboard in a headless browser, and time the changed tests.

## 2. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: PR-A merged.

- Verification: `pnpm openspec:overlap --change search-inventree-for-a-lot`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 2.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 2.2 Run `pnpm openspec:overlap --change search-inventree-for-a-lot`, then sync the delta specs into the main specs.

- [ ] 2.3 Record final open items in `notes.md`, archive the change as Done with its delivery, and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
