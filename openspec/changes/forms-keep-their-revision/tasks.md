# Implementation and delivery tasks

## Plan context

- Change name: `forms-keep-their-revision` (appears in every delivering branch and commit/PR subject).
- Related changes: `evidence-selection-lifetime` owns file selections. `bi-081-split-processing-workspace-batch-and-app` moves code in the same files; its PR-B and this change's PR-C shouldn't be open together.
- Artifacts: [proposal](proposal.md), [design](design.md) and the delta specs under `specs/`.
- Reuse decision: extend `Replan`, `useFieldDraft` and `InstructionForm`'s pinned revision; no new dependency.
- Source to reuse: branch `fix/batch-page-read-order` (#1674, closed) holds the simulated server, the sequence tests, `useFailedReadRetry` and, in its `notes.md`, what each caller relied on a remount to clear. Delete it once PR-G has merged.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                                                                           | Prerequisites                            |
| ---- | ---------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| 1    | Behaviour        | Capture's settings and instructions are never saved over values they didn't show (#1676, #1694)   | #1686 merged                             |
| 2    | Behaviour        | Processing's edits carry their own base and are planned again when it still holds (#1307, #1317)  | PR-A merged                              |
| 3    | Behaviour        | Processing shows the newest batch over drafts, and only a discard clears them                     | PR-B merged                              |
| 4    | Behaviour        | Changes outlives a revision, and Mark reviewed and Prepare are repeated as sent (#1561, #1695)    | PR-C merged                              |
| 5    | Behaviour        | Review, Records and Capture's group forms carry their base, and their pages show the newest batch | PR-D merged                              |
| 6    | Behaviour        | One rule decides every banner (#1558)                                                             | PR-E merged                              |
| 7    | Behaviour        | Every failed read on the page recovers by itself                                                  | PR-A merged; any order with PR-B to PR-F |
| 8    | Sync and archive | Specs synced and change archived                                                                  | Every other bundle merged                |

## PR delivery map

| Bundle | Outcome and included work                                                                                                 | Task/checklist coverage | Why this boundary is sensible                                                                   | Prerequisites and merge order            | Base, branch and subject                                                                                                                                     | Verification and merge gates                                                                                                |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | Capture's settings and instructions are never saved over values they didn't show (#1676, #1694)                           | Task 1                  | The two cases that lose saved data today; one panel                                             | #1686 merged                             | Base `main`; branch `fix/forms-keep-their-revision-settings`; subject `fix(forms-keep-their-revision): save only what was changed in the batch settings`     | The task's checks, a clean exact-head review and green CI                                                                   |
| PR-B   | Processing's edits carry their own base and are planned again when it still holds (#1307, #1317)                          | Task 2                  | Adds the rule while the page still behaves as before, so it is reviewed alone                   | PR-A merged                              | Base `main`; branch `fix/forms-keep-their-revision-edits`; subject `fix(forms-keep-their-revision): save a correction after an unrelated change`             | The task's checks, a clean exact-head review and green CI                                                                   |
| PR-C   | Processing shows the newest batch over drafts, and only a discard clears them                                             | Task 3                  | Needs PR-B, since drafts must hold their base first; one page                                   | PR-B merged                              | Base `main`; branch `fix/forms-keep-their-revision-processing`; subject `fix(forms-keep-their-revision): keep what is open on Processing through every read` | The task's checks, a clean exact-head review and green CI                                                                   |
| PR-D   | Changes outlives a revision, and Mark reviewed and Prepare are repeated as sent (#1561, #1695)                            | Task 4                  | Commands without a draft, apart from Review's forms; safe alone, as Review's key doesn't change | PR-C merged                              | Base `main`; branch `fix/forms-keep-their-revision-changes`; subject `fix(forms-keep-their-revision): keep an approval's round through a newer batch`        | The task's checks, a clean exact-head review and green CI                                                                   |
| PR-E   | Review, Records and Capture's group forms carry their base, and their pages show the newest batch                         | Task 5                  | The same two steps as PR-B and PR-C, once proven on Processing                                  | PR-D merged                              | Base `main`; branch `fix/forms-keep-their-revision-review`; subject `fix(forms-keep-their-revision): keep every page's drafts through every read`            | The task's checks, a clean exact-head review and green CI                                                                   |
| PR-F   | One rule decides every banner (#1558)                                                                                     | Task 6                  | Replaces the last comparisons, once no form depends on them                                     | PR-E merged                              | Base `main`; branch `fix/forms-keep-their-revision-banners`; subject `fix(forms-keep-their-revision): announce only what is held back`                       | The task's checks, a clean exact-head review and green CI                                                                   |
| PR-G   | Every failed read on the page recovers by itself                                                                          | Task 7                  | Independent of forms; adds reads, so it is judged alone                                         | PR-A merged; any order with PR-B to PR-F | Base `main`; branch `fix/forms-keep-their-revision-retry`; subject `fix(forms-keep-their-revision): read a failed read again until it works`                 | The task's checks, a clean exact-head review and green CI                                                                   |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | Task 8                  | Closes the change once all delivered work has merged                                            | Every other bundle merged                | Base `main`; branch `docs/forms-keep-their-revision-archive`; subject `docs(forms-keep-their-revision): sync specs and archive`                              | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge |

## 1. Capture's settings and instructions

- PR delivery: PR-A.

- Outcome: a save never replaces a saved value the operator didn't see or change.

- Scope and approach: `BatchSettingsPanel`, `settings-model.ts` and the queue. After "Keep my edits", the settings that differ from the batch they were loaded from go over the newer one, and the rest come from it. The instructions field is read-only until it shows the instructions of the revision a save would name.

- Prerequisites: #1686 merged.

- Acceptance: both requirements in `capture-batch-settings`.

- TDD approach: a failing test for #1694 and for each of the three routes in #1676.

- Verification: the named test files, frontend typecheck, lint and `pnpm test:obligations` locally; the full tiers in CI.

- Risks and decisions: the operator's own saves must not lock the instructions, or typing would stop after each autosave.

- [ ] 1.1 Set #1676 and #1694 to In progress. Confirm both on current `main`.

- [ ] 1.2 RED: another client's note replaced after "Keep my edits"; one failing test for each route in #1676; and one that the operator's own save leaves the instructions editable.

- [ ] 1.3 GREEN: rebuild the kept settings from the newer batch, and hold the field at every `queue.reset` and `queue.rebase`.

- [ ] 1.4 Extend `App.capture-review.feature.test.tsx` with a kept settings save over another client's, then the panel's order test with a second client's settings, and with late, failed and missing review reads.

## 2. Edits on Processing carry their base

- PR delivery: PR-B.

- Outcome: a correction, instruction or answer names the revision its form was opened on, and is saved after a change that doesn't touch it.

- Scope and approach: add `useFormBase`; make `edit`, `answerField` and the instruction save take the base; generalise `Replan` to compare the values a form was opened over; send Processing's instructions through `useRetainedCommand`, which keeps their key until answered; compare retries by what was asked. The page still takes newer batches as it does after #1686.

- Prerequisites: PR-A merged.

- Acceptance: `live-updates`, "An edit belongs to the read it started from" and the identity scenario of "An unanswered command is repeated as sent".

- TDD approach: failing scenarios for #1307 and #1317 first; then a seeded sequence of corrections, agent writes, refusals and lost replies.

- Verification: the named test files, frontend typecheck, lint and `pnpm test:obligations` locally; the full tiers in CI.

- Risks and decisions: an edit is sent again only after a definite refusal, never after a lost reply.

- [ ] 2.1 Set #1307 and #1317 to In progress. Check the design's PR-B rows against the code, and list for each form which values it sends that the operator didn't change.

- [ ] 2.2 RED: a correction refused after an unrelated agent write; an unchanged identity answer refused as different; a correction whose own reading changed; an instruction save sent twice after a lost reply.

- [ ] 2.3 GREEN: `useFormBase`, the comparison and its resend, and the choice between the draft and the new value.

- [ ] 2.4 Bring over the simulated server from `fix/batch-page-read-order`, check each behaviour it models against the server code it cites, and add the seeded sequence. Move #1686's follow tests onto it, which settles the three test findings of that pull request's round 7: a start changes the next Processing read, split lots name their predecessor and carry quantities, and the sequence waits on query settlement.

- [ ] 2.5 Remove the `TODO(#1307)` and `TODO(#1317)` markers.

## 3. Processing never drops what is open

- PR delivery: PR-C.

- Outcome: Processing shows the newest batch whatever is unsaved, and only a discard clears a draft.

- Scope and approach: key the page by the batch and the discard counter; clear each form's state where its own command is confirmed; keep unanswered starts, answers and Match keys through any save; clear named drafts at the press of a discard; keep a form whose lot, photo or question has gone, locked and discardable; let an answer be sent while a sibling in the drawer holds a draft.

- Prerequisites: PR-B merged.

- Acceptance: `live-updates`, "The batch page shows one batch", "Only the operator drops unsent input" and "An unanswered command is repeated as sent", on Processing.

- TDD approach: port the scenarios of #1674 rounds 2 and 3 that failed, and see each fail.

- Verification: the named test files, frontend typecheck, lint and `pnpm test:obligations` locally; the full tiers in CI.

- Risks and decisions: stop and return to the design if a review round finds a draft lost by a route the table doesn't list.

- [ ] 3.1 Recheck #1674's table of what a remount clears against the code, and record every row in `notes.md` with its new owner.

- [ ] 3.2 RED: the first keystroke after a newer read is kept; a correction begun while a discard loads is kept; a drawer stays open through its own answer, with the other question's draft; an answer typed for a lot that is then split stays; two drafts begun at different revisions each name their own; archiving elsewhere locks and keeps each form.

- [ ] 3.3 GREEN: remove the revision from the key, then the store that brought drawers back.

- [ ] 3.4 Lift #1686's limits: lots are current under a draft, and its save-or-discard banner goes from Processing.

- [ ] 3.5 Add drawers, answers, Match, starts, tab changes, split and merged lots, archiving and discards to the sequence.

## 4. Changes and the shared workspace

- PR delivery: PR-D.

- Outcome: an approval finds its round, and a lost Prepare makes one preparation.

- Scope and approach: on Changes, key `ManualWorkspace` by the batch and the discard counter, and clear what the revision in the key used to reset. On Review the key keeps the revision until PR-E, so untouched editors still remount on a newer batch. Send Mark reviewed and Prepare through `useRetainedCommand`.

- Prerequisites: PR-C merged.

- Acceptance: `live-updates`, the approval scenario of "The batch page shows one batch" and the preparation scenario of "An unanswered command is repeated as sent".

- TDD approach: #1561 in one fixed order, failing first, from #1674's test; then a lost Prepare.

- Verification: the named test files, frontend typecheck, lint and `pnpm test:obligations` locally; the full tiers in CI.

- Risks and decisions: selections, blocking issues and the last preview are cleared by the remount today. List each with its new owner before the key changes.

- [ ] 4.1 Set #1561 and #1695 to In progress. List what the workspace's remount clears, in `notes.md`.

- [ ] 4.2 RED: #1561; a Prepare and a Mark reviewed sent twice after a lost reply; a newer batch read under an open round; a reopened round refused as `stale_preparation`, and as `lot_retired`.

- [ ] 4.3 GREEN: the key on Changes, its owners and the retained commands.

- [ ] 4.4 Add approvals and preparations to the sequence.

## 5. Review, Records and Capture's group forms

- PR delivery: PR-E.

- Outcome: these forms keep their base, and their pages show the newest batch.

- Scope and approach: the design's PR-E rows, form by form, then the revision leaves Review's key and the wait under a draft goes from Review and Capture. A form whose lot, Part, warning or group has gone stays, locked.

- Prerequisites: PR-D merged.

- Acceptance: the `live-updates` requirements on Review, Records and Capture, and `review-records`, "Record-level edits with stated scope".

- TDD approach: a failing case for each group of forms: lot fields, Records fields, previews, warnings, the Map and a media group.

- Verification: the named test files, frontend typecheck, lint and `pnpm test:obligations` locally; the full tiers in CI.

- Risks and decisions: split Records from the lot forms if the first review round finds more than one class of problem.

- [ ] 5.1 Set #1696 to In progress. Check the design's PR-E rows against the code.

- [ ] 5.2 RED: a lot edit and a record edit refused after an unrelated agent write; a preview refused and its choices lost; the lot being edited merged elsewhere; a warning resolved while its reason is typed; an untouched editor showing new values once the revision leaves the key; a region moved elsewhere after its lot was chosen; an edit whose reply was lost, changed after loading current values; archiving elsewhere under a draft on each tab; a group location discarded without a reload of the page.

- [ ] 5.3 GREEN: move each form to `useFormBase`; preview again after a refusal, with the choices kept.

- [ ] 5.4 Make the base a required argument of `edit`, so a form without one doesn't compile.

- [ ] 5.5 Add these forms to the sequence, and a lot and a record edit to `App.capture-review.feature.test.tsx`.

## 6. The banners

- PR delivery: PR-F.

- Outcome: a banner shows only what is held back.

- Scope and approach: one banner function in place of the comparisons in `Batch`, `ReviewWorkspace`, `ManualWorkspace` and `RecordsStage`.

- Prerequisites: PR-E merged.

- Acceptance: `live-updates`, "Only a change held back is announced".

- TDD approach: #1558 in one fixed order, failing first, from #1674's test.

- Verification: the named test files, frontend typecheck, lint and `pnpm test:obligations` locally; the full tiers in CI.

- Risks and decisions: a real change by another client must still be announced; each removed banner needs a test of the case that keeps it.

- [ ] 6.1 Set #1558 to In progress. List every comparison of two revisions that ends in a banner or a disabled command.

- [ ] 6.2 RED: #1558, and a real change by another client under a draft and under an open round.

- [ ] 6.3 GREEN: the banner function.

- [ ] 6.4 Add the banner to the sequence's checks.

## 7. Failed reads

- PR delivery: PR-G.

- Outcome: a failed read on the page recovers without the operator.

- Scope and approach: bring over `useFailedReadRetry`, and check the refusal, visibility and connection again when the timer fires.

- Prerequisites: PR-A merged. Any order with PR-B to PR-F.

- Acceptance: `live-updates`, "A failed read of the batch is read again".

- TDD approach: the waits with a fake clock, and a refusal that arrives while a retry is due.

- Verification: the named test files, frontend typecheck, lint and `pnpm test:obligations` locally; the full tiers in CI.

- Risks and decisions: extra reads happen only while something has failed; a test counts none after a recovery.

- [ ] 7.1 List every read of the batch on screen and what repeats it today.

- [ ] 7.2 RED: each read that has no retry, and the refusal that arrives while one is due.

- [ ] 7.3 GREEN: one hook for all of them; remove the Capture read's own retry.

## 8. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change forms-keep-their-revision`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 8.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 8.2 Run `pnpm openspec:overlap --change forms-keep-their-revision`, then sync the delta specs into the main specs.

- [ ] 8.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
