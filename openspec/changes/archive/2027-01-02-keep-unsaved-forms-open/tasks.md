# Implementation and delivery tasks

## Plan context

- Change name: `keep-unsaved-forms-open` (appears in every delivering branch and commit/PR subject).
- Related changes: see [the proposal](proposal.md#change-identity-and-linked-items).
- Artifacts: [proposal.md](proposal.md), [design.md](design.md) and the deltas for [review-records](specs/review-records/spec.md) and [review-workspace](specs/review-workspace/spec.md).
- Reuse decision: no package. `useDirtySources` and `useFocusOnLeaving` are reused.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                        | Prerequisites |
| ---- | ---------------- | ---------------------------------------------- | ------------- |
| 1    | Frontend         | A form stays exactly while it has unsaved work | None          |
| 2    | Sync and archive | Specs synced and change archived               | PR-A merged   |

## PR delivery map

| Bundle | Outcome and included work                                                                                                 | Task/checklist coverage | Why this boundary is sensible                        | Prerequisites and merge order | Base, branch and subject                                                                                                                      | Verification and merge gates                                                                                                |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ---------------------------------------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | This plan, the rule in Records' forms and in Review's answer form. Fixes #1427 and #1476                                  | 1                       | Both issues are the two sides of one rule            | None                          | Base `main`; branch `fix/keep-unsaved-forms-open`; subject `fix(keep-unsaved-forms-open): keep a form open exactly while it has unsaved work` | The checks named below, demo video, review, full tiers in CI                                                                |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | 2                       | Closes the change once all delivered work has merged | PR-A merged                   | Base `main`; branch `docs/keep-unsaved-forms-open-archive`; subject `docs(keep-unsaved-forms-open): sync specs and archive`                   | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge |

## 1. A form stays exactly while it has unsaved work

- PR delivery: PR-A.

- Outcome: no form in Records loses unsaved work when what it edits goes, and no empty answer form stays in Review.

- Scope and approach: design D1 to D5. `useKeptForm.ts`, `KeptForm.tsx`, `RecordDetail.tsx`, `PartEditor.tsx`, `BoughtAs.tsx` and `DecisionPanel.tsx`.

- Prerequisites: None.

- Acceptance: both deltas.

- TDD approach: RED cases for each form, which fail because the form is gone, and for the answer form, which fail because it is still there.

- Verification: the touched component files, `pnpm typecheck`, `pnpm lint:frontend`, `pnpm lint:readability`, `pnpm lint:tests`, `pnpm test:obligations`, `pnpm build`, and a keyboard check in a headless browser against the mock.

- Risks and decisions: None.

- [x] 1.1 RED: add a case for each form and for the answer form, and see them fail.

- [x] 1.2 GREEN: keep each form of a record while it has unsaved work, and close a clean answer form with its question.

- [x] 1.3 Add a record that only an agent's value uses to the sequence test.

- [x] 1.4 Check by keyboard in a headless browser, record the demo and run the checks above.

## 2. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: PR-A merged.

- Verification: `pnpm openspec:overlap --change keep-unsaved-forms-open`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [x] 2.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [x] 2.2 Run `pnpm openspec:overlap --change keep-unsaved-forms-open`, then sync the delta specs into the main specs.

- [x] 2.3 Record final open items in `notes.md`, archive the change as Done with its delivery, and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
