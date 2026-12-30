# Implementation and delivery tasks

## Plan context

- Change name: `forms-keep-their-revision` (appears in every delivering branch and commit/PR subject).
- Related changes: `evidence-selection-lifetime` owns file selections. `bi-081-split-processing-workspace-batch-and-app` moves code in the same files; its PR-B and this change's PR-C shouldn't be open together.
- Artifacts: [proposal](proposal.md), [design](design.md) and the delta specs under `specs/`.
- Reuse decision: extend `Replan`, `useFieldDraft` and `InstructionForm`'s pinned revision; no new dependency.
- Source to reuse: branch `fix/batch-page-read-order` (#1674, closed) holds the simulated server, the sequence tests, `useFailedReadRetry` and, in its `notes.md`, what each caller relied on a remount to clear. Delete it once PR-F has merged.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                                                                          | Prerequisites                            |
| ---- | ---------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| 1    | Behaviour        | Custom instructions are never saved over text they didn't show (#1676)                           | #1686 merged                             |
| 2    | Behaviour        | Processing's edits carry their own base and are planned again when it still holds (#1307, #1317) | PR-A merged                              |
| 3    | Behaviour        | Processing shows the newest batch over drafts, and only a discard clears them                    | PR-B merged                              |
| 4    | Behaviour        | Review's and Records' forms carry their base, and Review shows the newest batch                  | PR-C merged                              |
| 5    | Behaviour        | Changes keeps its approval, and one rule decides every banner (#1558, #1561)                     | PR-D merged                              |
| 6    | Behaviour        | Every failed read on the page recovers by itself                                                 | PR-A merged; any order with PR-B to PR-E |
| 7    | Sync and archive | Specs synced and change archived                                                                 | Every other bundle merged                |

## PR delivery map

| Bundle | Outcome and included work                                                                                                 | Task/checklist coverage | Why this boundary is sensible                                                 | Prerequisites and merge order            | Base, branch and subject                                                                                                                                            | Verification and merge gates                                                                                                |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | Custom instructions are never saved over text they didn't show (#1676)                                                    | Task 1                  | The one case that loses saved text today; one panel                           | #1686 merged                             | Base `main`; branch `fix/forms-keep-their-revision-instructions`; subject `fix(forms-keep-their-revision): keep Custom instructions as read until they are current` | The task's checks, a clean exact-head review and green CI                                                                   |
| PR-B   | Processing's edits carry their own base and are planned again when it still holds (#1307, #1317)                          | Task 2                  | Adds the rule while the page still behaves as before, so it is reviewed alone | PR-A merged                              | Base `main`; branch `fix/forms-keep-their-revision-edits`; subject `fix(forms-keep-their-revision): save a correction after an unrelated change`                    | The task's checks, a clean exact-head review and green CI                                                                   |
| PR-C   | Processing shows the newest batch over drafts, and only a discard clears them                                             | Task 3                  | Needs PR-B, since drafts must hold their base first; one page                 | PR-B merged                              | Base `main`; branch `fix/forms-keep-their-revision-processing`; subject `fix(forms-keep-their-revision): keep what is open on Processing through every read`        | The task's checks, a clean exact-head review and green CI                                                                   |
| PR-D   | Review's and Records' forms carry their base, and Review shows the newest batch                                           | Task 4                  | The same two steps for the other pages, once proven on Processing             | PR-C merged                              | Base `main`; branch `fix/forms-keep-their-revision-review`; subject `fix(forms-keep-their-revision): keep Review's drafts through every read`                       | The task's checks, a clean exact-head review and green CI                                                                   |
| PR-E   | Changes keeps its approval, and one rule decides every banner (#1558, #1561)                                              | Task 5                  | Replaces the last comparisons, once no form depends on them                   | PR-D merged                              | Base `main`; branch `fix/forms-keep-their-revision-changes`; subject `fix(forms-keep-their-revision): announce only what is held back`                              | The task's checks, a clean exact-head review and green CI                                                                   |
| PR-F   | Every failed read on the page recovers by itself                                                                          | Task 6                  | Independent of forms; adds reads, so it is judged alone                       | PR-A merged; any order with PR-B to PR-E | Base `main`; branch `fix/forms-keep-their-revision-retry`; subject `fix(forms-keep-their-revision): read a failed read again until it works`                        | The task's checks, a clean exact-head review and green CI                                                                   |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | Task 7                  | Closes the change once all delivered work has merged                          | Every other bundle merged                | Base `main`; branch `docs/forms-keep-their-revision-archive`; subject `docs(forms-keep-their-revision): sync specs and archive`                                     | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge |

## 1. Custom instructions

- PR delivery: PR-A.

- Outcome: a save never replaces instructions the field didn't show.

- Scope and approach: `BatchSettingsPanel` and its instructions lane. The queue records which revision's instructions it holds; the field is read-only until that is the revision a save would name.

- Prerequisites: #1686 merged.

- Acceptance: `capture-batch-settings`, "Custom instructions are saved over the ones shown".

- TDD approach: a failing test for each of the three routes in #1676: the batch read first, "Keep my edits", and composing in another field.

- Verification: the named test files, frontend typecheck, lint and `pnpm test:obligations` locally; the full tiers in CI.

- Risks and decisions: the operator's own saves must not lock the field, or typing would stop after each autosave.

- [ ] 1.1 Set #1676 to In progress. Confirm the three routes on current `main`.

- [ ] 1.2 RED: one failing test for each route, and one that the operator's own save leaves the field editable.

- [ ] 1.3 GREEN: hold the field to the instructions of the revision the queue will name, at every `queue.reset` and `queue.rebase`.

- [ ] 1.4 Extend the panel's order test with late, failed and missing review reads.

## 2. Edits on Processing carry their base

- PR delivery: PR-B.

- Outcome: a correction, instruction or answer names the revision its form was opened on, and is saved after a change that doesn't touch it.

- Scope and approach: add `useFormBase`; make `edit`, `answerField` and the instruction save take the base; generalise `Replan` to compare the values a form was opened over; compare retries by what was asked. The page still takes newer batches as it does after #1686.

- Prerequisites: PR-A merged.

- Acceptance: `live-updates`, "An edit belongs to the read it started from" and the identity scenario of "An unanswered command is repeated as sent".

- TDD approach: failing scenarios for #1307 and #1317 first; then a seeded sequence of corrections, agent writes, refusals and lost replies.

- Verification: the named test files, frontend typecheck, lint and `pnpm test:obligations` locally; the full tiers in CI.

- Risks and decisions: an edit is sent again only after a definite refusal, never after a lost reply.

- [ ] 2.1 Set #1307 and #1317 to In progress. Check the design's PR-B rows against the code, and list for each form which values it sends that the operator didn't change.

- [ ] 2.2 RED: a correction refused after an unrelated agent write; an unchanged identity answer refused as different; a correction whose own reading changed.

- [ ] 2.3 GREEN: `useFormBase`, the comparison and its resend, and the choice between the draft and the new value.

- [ ] 2.4 Bring over the simulated server from `fix/batch-page-read-order`, check each behaviour it models against the server code it cites, and add the seeded sequence. Move #1686's follow tests onto it, which settles the three test findings of that pull request's round 7: a start changes the next Processing read, split lots name their predecessor and carry quantities, and the sequence waits on query settlement.

- [ ] 2.5 Remove the `TODO(#1307)` and `TODO(#1317)` markers.

## 3. Processing never drops what is open

- PR delivery: PR-C.

- Outcome: Processing shows the newest batch whatever is unsaved, and only a discard clears a draft.

- Scope and approach: key the page by the batch and the discard counter; clear each form's state where its own command is confirmed; keep unanswered starts, answers and Match keys through any save; clear named drafts at the press of a discard.

- Prerequisites: PR-B merged.

- Acceptance: `live-updates`, "The batch page shows one batch", "Only the operator drops unsent input" and "An unanswered command is repeated as sent", on Processing.

- TDD approach: port the scenarios of #1674 rounds 2 and 3 that failed, and see each fail.

- Verification: the named test files, frontend typecheck, lint and `pnpm test:obligations` locally; the full tiers in CI.

- Risks and decisions: stop and return to the design if a review round finds a draft lost by a route the table doesn't list.

- [ ] 3.1 Recheck #1674's table of what a remount clears against the code, and record every row in `notes.md` with its new owner.

- [ ] 3.2 RED: the first keystroke after a newer read is kept; a correction begun while a discard loads is kept; a drawer stays open through its own answer.

- [ ] 3.3 GREEN: remove the revision from the key, then the store that brought drawers back.

- [ ] 3.4 Lift #1686's limits: lots are current under a draft, and its save-or-discard banner goes from Processing.

- [ ] 3.5 Add drawers, answers, Match, starts, tab changes, archiving and discards to the sequence.

## 4. Review and Records

- PR delivery: PR-D.

- Outcome: Review's forms keep their base, and Review shows the newest batch.

- Scope and approach: the design's PR-D rows, form by form, then Review's key.

- Prerequisites: PR-C merged.

- Acceptance: the same requirements, on Review and Records.

- TDD approach: a failing case for each group of forms: lot fields, Records fields, previews, warnings and the Map.

- Verification: the named test files, frontend typecheck, lint and `pnpm test:obligations` locally; the full tiers in CI.

- Risks and decisions: split Records from the lot forms if the first review round finds more than one class of problem.

- [ ] 4.1 Check the design's PR-D rows against the code.

- [ ] 4.2 RED: a lot edit refused after an unrelated agent write; a preview refused and its choices lost.

- [ ] 4.3 GREEN: move each form to `useFormBase`; preview again after a refusal, with the choices kept.

- [ ] 4.4 Make the base a required argument of `edit`, so a form without one doesn't compile.

- [ ] 4.5 Add these forms to the sequence.

## 5. Changes and the banners

- PR delivery: PR-E.

- Outcome: an approval finds its round, and a banner shows only what is held back.

- Scope and approach: key `ManualWorkspace` by the batch; one banner function in place of the comparisons in `Batch`, `ReviewWorkspace`, `ManualWorkspace` and `RecordsStage`.

- Prerequisites: PR-D merged.

- Acceptance: `live-updates`, "Only a change held back is announced" and the approval scenario of "The batch page shows one batch".

- TDD approach: #1558 and #1561 in one fixed order each, failing first, from #1674's tests.

- Verification: the named test files, frontend typecheck, lint and `pnpm test:obligations` locally; the full tiers in CI.

- Risks and decisions: a real change by another client must still be announced; each removed banner needs a test of the case that keeps it.

- [ ] 5.1 Set #1558 and #1561 to In progress. List every comparison of two revisions that ends in a banner or a disabled command.

- [ ] 5.2 RED: both issues, and a real change by another client under a draft and under an open round.

- [ ] 5.3 GREEN: the banner function and the workspace key.

- [ ] 5.4 Add approvals and banners to the sequence.

## 6. Failed reads

- PR delivery: PR-F.

- Outcome: a failed read on the page recovers without the operator.

- Scope and approach: bring over `useFailedReadRetry`, and check the refusal, visibility and connection again when the timer fires.

- Prerequisites: PR-A merged. Any order with PR-B to PR-E.

- Acceptance: `live-updates`, "A failed read of the batch is read again".

- TDD approach: the waits with a fake clock, and a refusal that arrives while a retry is due.

- Verification: the named test files, frontend typecheck, lint and `pnpm test:obligations` locally; the full tiers in CI.

- Risks and decisions: extra reads happen only while something has failed; a test counts none after a recovery.

- [ ] 6.1 List every read of the batch on screen and what repeats it today.

- [ ] 6.2 RED: each read that has no retry, and the refusal that arrives while one is due.

- [ ] 6.3 GREEN: one hook for all of them; remove the Capture read's own retry.

## 7. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change forms-keep-their-revision`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 7.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 7.2 Run `pnpm openspec:overlap --change forms-keep-their-revision`, then sync the delta specs into the main specs.

- [ ] 7.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
