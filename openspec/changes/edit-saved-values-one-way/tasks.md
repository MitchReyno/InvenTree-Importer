# Implementation and delivery tasks

## Plan context

- Change name: `edit-saved-values-one-way` (appears in every delivering branch and commit/PR subject).
- Related changes: see [the proposal](proposal.md#change-identity-and-linked-items).
- Artifacts: [proposal.md](proposal.md), [design.md](design.md) and the spec deltas for [saved-value-edits](specs/saved-value-edits/spec.md) and [review-records](specs/review-records/spec.md).
- Reuse decision: the trial's `contracts/src/replaced-value.ts`. No package.

Tasks 1 to 3 are approved. No task from 4 on starts before the owner's decision after task 3.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                                                             | Prerequisites                                        |
| ---- | ---------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------- |
| 1    | Feature          | Hold the edits of a Part's text in one store                                        | The trial's first PR (#1942) merged                  |
| 1b   | Fix              | Rebuild the store so that it keeps only what can't be worked out                    | PR-A                                                 |
| 2    | Fix              | Move the other Records fields                                                       | PR-A2                                                |
| 3    | Fix              | Finish Records, and take its unsaved work from the store                            | PR-B                                                 |
| 4    | Fix              | The server compares lots, Parts and exclusions                                      | PR-C and the owner's answer at the first stop point  |
| 5    | Fix              | Move Review's lots, and keep one open while it has an edit                          | PR-D                                                 |
| 6    | Fix              | The Map and Examine name what they replace                                          | PR-E and the owner's answer at the second stop point |
| 7    | Fix              | A group's name and location, a file's note and an attachment name what they replace | PR-E and the owner's answer at the second stop point |
| 8    | Fix              | Processing keeps what is typed when something else is saved                         | PR-F and PR-G                                        |
| 9    | Refactor         | Decide on Capture's settings form, and remove the old hooks                         | PR-H                                                 |
| 10   | Sync and archive | Specs synced and change archived                                                    | Every other PR merged                                |

## PR delivery map

| Bundle | Outcome and included work                                                                                                 | Task/checklist coverage | Why this boundary is sensible                                                          | Prerequisites and merge order                        | Base, branch and subject                                                                                                                                     | Verification and merge gates                                                                                                |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | Hold the edits of a Part's text in one store                                                                              | 1                       | The store, its rule and its test, with three forms simple enough to review beside them | The trial's first PR (#1942) merged                  | Base `main`; branch `feat/edit-saved-values-one-way-store`; subject `feat(edit-saved-values-one-way): hold a Part's edits in one store`                      | Independent review of the exact head, CI green                                                                              |
| PR-A2  | Rebuild the store so that it keeps only what can't be worked out                                                          | 1b                      | One file and its tests, under the three forms that use it, before more forms do        | PR-A                                                 | Base `main`; branch `fix/edit-saved-values-one-way-one-base`; subject `fix(edit-saved-values-one-way): keep the saved value a field last showed as its base` | Independent review of the exact head, CI green. A fault in the order of events in round 1 or 2 stops the work               |
| PR-B   | Move the other Records fields                                                                                             | 2                       | One page's fields, all compared by the server already                                  | PR-A2                                                | Base `main`; branch `fix/edit-saved-values-one-way-records-fields`; subject `fix(edit-saved-values-one-way): move the Records fields to the store`           | Independent review of the exact head, CI green                                                                              |
| PR-C   | Finish Records, and take its unsaved work from the store                                                                  | 3                       | The first page that is wholly moved, so it can be judged                               | PR-B                                                 | Base `main`; branch `fix/edit-saved-values-one-way-records`; subject `fix(edit-saved-values-one-way): take Records' unsaved work from the store`             | Independent review of the exact head, CI green                                                                              |
| PR-D   | The server compares lots, Parts and exclusions                                                                            | 4                       | The contract changes on both sides at once, and the page otherwise behaves as before   | PR-C and the owner's answer at the first stop point  | Base `main`; branch `fix/edit-saved-values-one-way-lots-server`; subject `fix(edit-saved-values-one-way): refuse a lot or Part saved over a newer one`       | Independent review of the exact head, CI green                                                                              |
| PR-E   | Move Review's lots, and keep one open while it has an edit                                                                | 5                       | The second page, on top of a server that compares                                      | PR-D                                                 | Base `main`; branch `fix/edit-saved-values-one-way-lots`; subject `fix(edit-saved-values-one-way): keep a lot open while it has unsaved work`                | Independent review of the exact head, CI green                                                                              |
| PR-F   | The Map and Examine name what they replace                                                                                | 6                       | Both use the same region forms                                                         | PR-E and the owner's answer at the second stop point | Base `main`; branch `fix/edit-saved-values-one-way-map`; subject `fix(edit-saved-values-one-way): hold the Map's picks and readings as edits`                | Independent review of the exact head, CI green                                                                              |
| PR-G   | A group's name and location, a file's note and an attachment name what they replace                                       | 7                       | The files have their own revision, lock and sender                                     | PR-E and the owner's answer at the second stop point | Base `main`; branch `fix/edit-saved-values-one-way-groups`; subject `fix(edit-saved-values-one-way): refuse a group's name saved over a newer one`           | Independent review of the exact head, CI green                                                                              |
| PR-H   | Processing keeps what is typed when something else is saved                                                               | 8                       | The last page that holds a batch back                                                  | PR-F and PR-G                                        | Base `main`; branch `fix/edit-saved-values-one-way-processing`; subject `fix(edit-saved-values-one-way): keep what is typed on Processing through a save`    | Independent review of the exact head, CI green                                                                              |
| PR-I   | Decide on Capture's settings form, and remove the old hooks                                                               | 9                       | Ends the time with two ways                                                            | PR-H                                                 | Base `main`; branch `refactor/edit-saved-values-one-way-settings`; subject `refactor(edit-saved-values-one-way): remove the old ways to hold an edit`        | Independent review of the exact head, CI green                                                                              |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | 10                      | Closes the change once all delivered work has merged                                   | Every other bundle merged                            | Base `main`; branch `docs/edit-saved-values-one-way-archive`; subject `docs(edit-saved-values-one-way): sync specs and archive`                              | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge |

## 1. The store, and a Part's text

- PR delivery: PR-A.

- Outcome: Hold the edits of a Part's text in one store.

- Scope and approach: `frontend/src/edits/`, `useBatchStores`, `commit` in `Batch.tsx`, `PartEditor` and `PartDescriptionField`. See [the life of an edit](design.md#the-life-of-an-edit).

- Prerequisites: The trial's first PR (#1942) has merged.

- Acceptance: Every requirement of the spec delta that a Part's text can show. "Values nobody edited stay current" waits for PR-E, because Review's lots still hold a newer batch back.

- TDD approach: The shared sequence test first, against a store that does nothing.

- Verification: The new unit tests, the component tests of `components/review/records`, type-check, lint and build. Each new test file is timed against its budget.

- Risks and decisions: Two ways to hold an edit exist until PR-I. `commit` must carry both.

- [x] 1.1 Take the baseline for the [first stop point](design.md#when-to-stop) and record it in `notes.md`: Records' lines without tests, its special cases and its test times.

- [x] 1.2 Confirm the trial's rule as merged, and bring this design up to date with it.

- [x] 1.3 RED: the seeded sequence test, including reads that change without a new revision, and one failing test each for #1426 and #1900.

- [x] 1.4 GREEN: the transitions, picks still being read included, the store, `useSavedValue`, the notice, and the three definitions.

- [x] 1.5 Report the store's edits into each page's list as it is now.

- [x] 1.6 Keep a moved form on when Records is read at a newer revision than the page's batch, and take nothing for it from that batch. Have the three old ways to discard read the saved values and then end the store's edits. Test on the page: type a name, let an unrelated save raise the revision, wait for Records, and save without a question. Then the same with the name itself changed, and **Keep mine**. Then a lost reply followed by **Discard changes**.

- [x] 1.7 Put `commit` behind the sender interface, and send edits again by comparing them. Read what is saved from the query, not from the batch on the page.

- [x] 1.8 Add the table that answers for every kind of change, the clients' types that follow it, and the list of every file that still uses an old hook.

- [x] 1.9 Update `frontend/ARCHITECTURE.md` with who owns an edit.

## 1b. The store, rebuilt

- PR delivery: PR-A2.

- Outcome: Rebuild the store so that it keeps only what can't be worked out.

- Scope and approach: `frontend/src/edits/` and the three forms of task 1. See [the life of an edit](design.md#the-life-of-an-edit).

- Prerequisites: Task 1.

- Acceptance: The same requirements. A saved value that changes under typed text is asked about at once.

- TDD approach: The random test first has to reach the order that stopped PR-B within CI's count, and fail on that store.

- Verification: The random test at its CI count and at 50,000 orders or more, the tests of `edits` and of Records, type-check, lint and build.

- Risks and decisions: If round 1 or 2 of its review finds another fault in the order of events, the work stops and the owner decides.

- [x] 1b.1 Make the random test meet typed text, and another client's save under it, far more often. Show that it fails on the store of PR-B.

- [x] 1b.2 Rebuild the store from the field table, and drop the rules that go.

- [x] 1b.3 Run the random test deep, and try to break the store by hand.

## 2. The other Records fields

- PR delivery: PR-B.

- Outcome: Move the other Records fields.

- Scope and approach: Sourcing, parameters, category, companies, templates, fills, company part, bought as and the Part decision. Answers to a field's question join the list.

- Prerequisites: Task 1b.

- Acceptance: The same requirements for each field, and #1908.

- TDD approach: One failing test for #1908. The definitions' table test fails for each missing one.

- Verification: The component tests of `components/review/records`, and the tests of `records`.

- Risks and decisions: [Each edit is what the server compares as one value](design.md#one-save-with-several-values). A category move is the one form here that holds several.

- [ ] 2.1 Settle what counts as one value for each form, and write it in the definition. A category move is drawn from the newest read, so a parameter another tab adds meanwhile can be answered for. The company name sent with a company part is taken from the company chosen. Sending a category move's edits together needs several values in one save, so that part of the store comes here if the move does.

- [ ] 2.2 RED then GREEN: a choice whose new record was retired is still named (#1908), and one whose answer was lost is saved once it is read (#1946).

- [ ] 2.3 Move each form, and give the Part decision a base, also when it is saved unchanged.

- [ ] 2.4 RED then GREEN: a pick still being read keeps the base from when it was made (#1863), which is the value last drawn and not the one the form was given, and a read that lands meanwhile doesn't end it. Typing just after a mapping was read doesn't drop the mapping (#1968).

- [ ] 2.5 Let input that replaces nothing join the store, and move `FieldQuestion` off `useDraft`. Test it on Examine too: type, save something beside it, leave. Then have another question take its place meanwhile.

- [ ] 2.6 RED then GREEN: a page that reloads itself after a lost reply on an existing Part still offers to send it again.

- [ ] 2.7 Delete `useFieldDraft`, `useDraft` and `field-draft.ts`, and take these files off the lint list.

## 3. Records finished

- PR delivery: PR-C.

- Outcome: Finish Records, and take its unsaved work from the store.

- Scope and approach: `StockDetailsEditor`, `CatalogueDraftEditor`, `DraftOffers`, `KeptForm`, `RecordDetail` and `RecordsStage`.

- Prerequisites: Task 2.

- Acceptance: Unsaved work is kept, and the page knows all of it, for every form in Records.

- TDD approach: A failing test for the parent pick of #1931.

- Verification: The same component tests, and a keyboard check in a browser.

- Risks and decisions: `KeptForm` must still keep the focus and its notice.

- [ ] 3.1 RED then GREEN: a picked parent category counts as unsaved, and Records shows how to discard it when leaving is refused.

- [ ] 3.2 Move stock details and new catalogue records.

- [ ] 3.3 Let MPN and manufacturer answers, messages, flag reasons and the datasheet fetch join the list. Test an MPN answer on Examine, and a flag reason in Lots.

- [ ] 3.4 Take Records' unsaved work from the store, and remove the props that reported it there, and the check that turns Records off at a newer revision. Examine and Lots still report into their own lists.

- [ ] 3.5 Read every `useState` in Records, and record each one left and why.

- [ ] 3.6 Measure the [first stop point](design.md#when-to-stop), record it in `notes.md` beside the baseline, and stop for the owner's decision.

## 4. The server compares lots and Parts

- PR delivery: PR-D.

- Outcome: The server compares lots, Parts and exclusions.

- Scope and approach: `contracts` and `intake-server/src/capture`. The forms send what the operator was last told is saved, or what they began from.

- Prerequisites: Task 3.

- Acceptance: A save never replaces a value the operator wasn't shown, for each value of this PR.

- TDD approach: PostgreSQL tests that save over a newer value, failing first.

- Verification: `pnpm contracts:check`, and the touched files with `pnpm db:intake test:files`.

- Risks and decisions: The agents write lots too, through their own checks. They must not need a base.

- [ ] 4.1 List every writer of a lot, a Part's choice and an exclusion, and say what each sends. Comparing matches also names the lots that share the Part.

- [ ] 4.2 RED then GREEN: refuse each old base with one new refusal, and write nothing.

- [ ] 4.3 Send bases from every caller, buttons included, and raise the client level. `useReplan` hands the change what the operator was last told of.

- [ ] 4.4 Tell the new refusal from a moved revision by its code, and keep the names it carries.

- [ ] 4.5 RED then GREEN on the page, for a lot, a Part, leaving a lot out and comparing matches: it changes elsewhere, the operator is told, saves again, and it is saved.

- [ ] 4.6 Count how often a Part's whole choice asks in the agents' scripted run.

## 5. Review's lots

- PR delivery: PR-E.

- Outcome: Move Review's lots, and keep one open while it has an edit.

- Scope and approach: `ReviewWorkspace`, `DecisionPanel`, `QuickLotEdit`, `CaptureEditor`, `ExcludeLot`, `CompareMatches` and `ObservationMove`. Bulk edit, Restructure and answers join the list.

- Prerequisites: Task 4.

- Acceptance: Unsaved work is kept, and values nobody edited stay current, in Review.

- TDD approach: #1905 reproduced first.

- Verification: The component tests of `components/review`, `components/operator` and `components/capture`, and a browser check.

- Risks and decisions: Lots remount on every save today, and something may count on it.

- [ ] 5.1 RED: an edit in a lot that another tab retires is lost (#1905), and a lot picked to move a reading to doesn't count as unsaved (#1931).

- [ ] 5.2 GREEN: move the forms, and keep a lot open while it has an edit.

- [ ] 5.3 Find what relies on the remount and on holding a batch back in Lots and Records, then remove both. Ready to add and Added share that key, and keep their reset.

- [ ] 5.4 Delete `useFieldEdit` and `useInputReport`.

- [ ] 5.5 Measure the [second stop point](design.md#when-to-stop), and ask the owner whether to go on.

## 6. The Map and Examine

- PR delivery: PR-F.

- Outcome: The Map and Examine name what they replace.

- Scope and approach: `RegionStage`, `ReadingEdit`, `ReviewMap`, `TellExamine`, and `evidence-observations.service.ts`.

- Prerequisites: Task 5.

- Acceptance: The same requirements for places, readings and picks.

- TDD approach: Failing tests for the other picks of #1931, and a PostgreSQL test for each new base.

- Verification: The touched component and PostgreSQL files.

- Risks and decisions: A region and its readings may be two values or one.

- [ ] 6.1 RED then GREEN: each pick counts as unsaved.

- [ ] 6.2 Add bases for a region's place, readings and visible count, and for a suggested new version, and raise the client level.

- [ ] 6.3 Move the forms, stop holding a batch back on the Map, and delete `useReplan`, `Replan` and `useRegionChoice`. A file's lot joins the list. Test a reading on Examine: type, save something beside it, leave.

- [ ] 6.4 `useIdentityAnswer` passes its plan as a `Replan`, in one save or two, and `answerField` has a rebase of its own. Send both again through the sender, and keep their checks of the question.

## 7. Groups and files

- PR delivery: PR-G.

- Outcome: A group's name and location, a file's note and an attachment name what they replace.

- Scope and approach: `EvidenceGroup`, `MediaTextEditor`, `GroupLocationControl`, `SubjectAttachmentChoice`, `useEvidenceWorkspace`, and `media/edit.service.ts`.

- Prerequisites: Task 5.

- Acceptance: A save never replaces a value the operator wasn't shown, for a group's name or a file's note. Values nobody edited stay current among the files.

- TDD approach: A PostgreSQL test for each new base. On the page, a name typed while another file changes is refused today, and has to be saved.

- Verification: The touched component and PostgreSQL files.

- Risks and decisions: The name saves on leaving the field, so its notice must not take the focus.

- [ ] 7.1 RED then GREEN: refuse a group's name, its location, a file's note and an attachment over a newer one. Raise the client level.

- [ ] 7.2 Put `useEvidenceWorkspace` behind the sender interface, and keep its request and key in `useBatchStores`.

- [ ] 7.3 Move the forms, and let a new group's name, page ranges, crops and uploads join the list.

- [ ] 7.4 Put the Map's `link()` behind the same sender.

- [ ] 7.5 Then stop holding newer files back, except while a group's instructions are typed, and remove the frozen revision. A file selection keeps its own, and joins the list.

## 8. Processing

- PR delivery: PR-H.

- Outcome: Processing keeps what is typed when something else is saved.

- Scope and approach: `InstructionField`, `InstructionForm`, `ProcessingWorkspace` and `Batch.tsx`.

- Prerequisites: Tasks 6 and 7.

- Acceptance: Another form's save drops nothing, and values nobody edited stay current.

- TDD approach: #1698 reproduced first, for each kind of input on the step.

- Verification: The component tests of `components/processing` and `components/batches`, the new mounted sequence test, and a browser check.

- Risks and decisions: An earlier pull request (#1674) lost drafts here. Each thing the remount clears is listed before it goes.

- [ ] 8.1 List what each save relies on the remount to clear.

- [ ] 8.2 RED then GREEN: typed input stays through a save beside it (#1698).

- [ ] 8.3 Put the instructions' command behind the sender interface, keep its request and key in `useBatchStores`, and use one editor on Processing and for groups.

- [ ] 8.4 Let answers, messages, image choices and the images' redo request join the list. Then stop holding a batch back, and holding files back for a group's instructions. Test a group that another tab ungroups while its note is typed.

- [ ] 8.5 Add the mounted sequence test.

## 9. The settings form, and the old hooks

- PR delivery: PR-I.

- Outcome: Decide on Capture's settings form, and remove the old hooks.

- Scope and approach: `BatchSettingsPanel` if it gains, `EvidenceNoteForm`, and what is left of the old hooks on a batch's pages.

- Prerequisites: Task 8.

- Acceptance: No batch page uses an old hook, and the settings behave as the trial left them.

- TDD approach: The trial's seeded test must pass unchanged if the form moves. Otherwise nothing but removal is left.

- Verification: The component tests of `components/capture`, and lint without its list.

- Risks and decisions: The settings form may be better left alone.

- [ ] 9.1 Decide with evidence whether the settings form's held values move, and record why.

- [ ] 9.2 Stop holding a batch back on Capture. If the settings form stays and can't take a newer batch while it is edited, say so in the spec before the archive.

- [ ] 9.3 Remove `useReportDirty` and `useDirtySources` from the batch's pages, and the lint list. The settings pages keep `useReportDirty`.

## 10. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change edit-saved-values-one-way`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 10.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 10.2 Run `pnpm openspec:overlap --change edit-saved-values-one-way`, then sync the delta specs into the main specs (`skip_specs: true` changes have none).

- [ ] 10.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
