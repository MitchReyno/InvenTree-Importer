# Implementation and delivery tasks

## Plan context

- Change name: `search-inventree-from-bulk-record-forms` (appears in every delivering branch and commit/PR subject).
- Related changes: see [the proposal](proposal.md#change-identity-and-linked-items).
- Artifacts: [proposal.md](proposal.md), [design.md](design.md) and the delta for [capture-reference-selection](specs/capture-reference-selection/spec.md).
- Reuse decision: no package. `RecordPicker` and the forms' own question are reused.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                                   | Prerequisites |
| ---- | ---------------- | --------------------------------------------------------- | ------------- |
| 1    | Test fixtures    | The two fixtures give only states the server would        | None          |
| 2    | Frontend         | A pick replaces what was on screen; the bulk forms search | 1             |
| 3    | Sync and archive | Specs synced and change archived                          | PR-A merged   |

## PR delivery map

| Bundle | Outcome and included work                                                                                                 | Task/checklist coverage | Why this boundary is sensible                                       | Prerequisites and merge order | Base, branch and subject                                                                                                                                                 | Verification and merge gates                                                                                                |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | This plan, the fixtures, the rule in all four forms and the bulk forms' search. Fixes #1531, #1863 and #1873              | 1, 2                    | One rule covers all four forms, and its tests stand on the fixtures | None                          | Base `main`; branch `feat/search-inventree-from-bulk-record-forms`; subject `feat(search-inventree-from-bulk-record-forms): search InvenTree from the bulk record forms` | The checks named below, demo video, review, full tiers in CI                                                                |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | 3                       | Closes the change once all delivered work has merged                | PR-A merged                   | Base `main`; branch `docs/search-inventree-from-bulk-record-forms-archive`; subject `docs(search-inventree-from-bulk-record-forms): sync specs and archive`              | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge |

## 1. Fixtures the server could have produced

- PR delivery: PR-A.

- Outcome: `readBatch` is built by the steps that would make it, and `recordCatalogue` serves one batch.

- Scope and approach: `frontend/src/test/records-stage.ts`, `frontend/src/components/capture/fixtures/record-catalogue.ts` and their users.

- Prerequisites: None.

- Acceptance: #1873.

- TDD approach: a fixture has no failing behaviour to start from. The new refusal gets a case beside a valid one.

- Verification: every test file that uses either fixture.

- Risks and decisions: None.

- [x] 1.1 Give `recordCatalogue` the batch it serves, and refuse others.

- [x] 1.2 Build `readBatch` with the lot revisions and stream position the server would give.

## 2. A pick replaces only what was on screen

- PR delivery: PR-A.

- Outcome: both bulk forms search InvenTree, and all four forms ask about anything saved during a read.

- Scope and approach: design D1 to D4. `CataloguePicker.tsx`, `draft.tsx`, `CompanyEditor.tsx`, `TemplateEditor.tsx`, `PartEditor.tsx`, `CatalogueDraftEditor.tsx` and `records/catalogue-drafts.ts`.

- Prerequisites: task 1.

- Acceptance: the `capture-reference-selection` delta.

- TDD approach: RED cases for each form with a change made during the read, and one that arrives with the click. They fail because each form takes what it replaces when the choice arrives.

- Verification: the touched component, unit and unit-dom files, `pnpm typecheck`, `pnpm lint:frontend`, `pnpm lint:readability`, `pnpm lint:tests`, `pnpm test:obligations`, `pnpm build`, and a keyboard check in a headless browser against the mock.

- Risks and decisions: None.

- [x] 2.1 RED: add the cases and the sequence test, and see them fail.

- [x] 2.2 GREEN: report a pick in the click, and hold what each form showed.

- [x] 2.3 GREEN: search InvenTree from both bulk forms.

- [x] 2.4 Remove both the TODO markers for #1863, update the hints, check by keyboard in a headless browser, record the demo and run the checks above.

## 3. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: PR-A merged.

- Verification: `pnpm openspec:overlap --change search-inventree-from-bulk-record-forms`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 3.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 3.2 Run `pnpm openspec:overlap --change search-inventree-from-bulk-record-forms`, then sync the delta specs into the main specs.

- [ ] 3.3 Record final open items in `notes.md`, archive the change as Done with its delivery, and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
