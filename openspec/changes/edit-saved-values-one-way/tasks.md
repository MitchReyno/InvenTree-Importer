# Implementation and delivery tasks

## Plan context

- Change name: `edit-saved-values-one-way` (appears in every delivering branch and commit/PR subject).
- Related changes: see [the proposal](proposal.md#change-identity-and-linked-items).
- Artifacts: [proposal.md](proposal.md), [design.md](design.md) and the [spec delta](specs/saved-value-edits/spec.md).
- Reuse decision: the trial's `contracts/src/replaced-value.ts`. No package.

No task starts before the owner approves the plan.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                                        | Prerequisites                                        |
| ---- | ---------------- | -------------------------------------------------------------- | ---------------------------------------------------- |
| 1    | Feature          | Hold the edits of a Part's text in one store                   | The trial's first PR merged                          |
| 2    | Fix              | Move the other Records fields                                  | PR-A                                                 |
| 3    | Fix              | Finish Records, and take its unsaved work from the store       | PR-B                                                 |
| 4    | Fix              | The server compares lots, Parts and exclusions                 | PR-C and the owner's answer at the first stop point  |
| 5    | Fix              | Move Review's lots, and keep one open while it has an edit     | PR-D                                                 |
| 6    | Fix              | The Map and Examine name what they replace                     | PR-E and the owner's answer at the second stop point |
| 7    | Fix              | A photo group's name, note and location name what they replace | PR-E and the owner's answer at the second stop point |
| 8    | Fix              | Processing keeps what is typed when something else is saved    | PR-F and PR-G                                        |
| 9    | Fix              | Batch defaults can be tried again, and the old hooks go        | PR-H                                                 |
| 10   | Sync and archive | Specs synced and change archived                               | Every other PR merged                                |

## PR delivery map

| Bundle | Outcome and included work                                                                                                 | Task/checklist coverage | Why this boundary is sensible                                                          | Prerequisites and merge order                        | Base, branch and subject                                                                                                                                  | Verification and merge gates                                                                                                |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | Hold the edits of a Part's text in one store                                                                              | 1                       | The store, its rule and its test, with three forms simple enough to review beside them | The trial's first PR merged                          | Base `main`; branch `feat/edit-saved-values-one-way-store`; subject `feat(edit-saved-values-one-way): hold a Part's edits in one store`                   | Independent review of the exact head, CI green                                                                              |
| PR-B   | Move the other Records fields                                                                                             | 2                       | One page's fields, all compared by the server already                                  | PR-A                                                 | Base `main`; branch `fix/edit-saved-values-one-way-records-fields`; subject `fix(edit-saved-values-one-way): move the Records fields to the store`        | Independent review of the exact head, CI green                                                                              |
| PR-C   | Finish Records, and take its unsaved work from the store                                                                  | 3                       | The first page that is wholly moved, so it can be judged                               | PR-B                                                 | Base `main`; branch `fix/edit-saved-values-one-way-records`; subject `fix(edit-saved-values-one-way): take Records' unsaved work from the store`          | Independent review of the exact head, CI green                                                                              |
| PR-D   | The server compares lots, Parts and exclusions                                                                            | 4                       | The contract changes on both sides at once, and the page otherwise behaves as before   | PR-C and the owner's answer at the first stop point  | Base `main`; branch `fix/edit-saved-values-one-way-lots-server`; subject `fix(edit-saved-values-one-way): refuse a lot or Part saved over a newer one`    | Independent review of the exact head, CI green                                                                              |
| PR-E   | Move Review's lots, and keep one open while it has an edit                                                                | 5                       | The second page, on top of a server that compares                                      | PR-D                                                 | Base `main`; branch `fix/edit-saved-values-one-way-lots`; subject `fix(edit-saved-values-one-way): keep a lot open while it has unsaved work`             | Independent review of the exact head, CI green                                                                              |
| PR-F   | The Map and Examine name what they replace                                                                                | 6                       | Both use the same region forms                                                         | PR-E and the owner's answer at the second stop point | Base `main`; branch `fix/edit-saved-values-one-way-map`; subject `fix(edit-saved-values-one-way): hold the Map's picks and readings as edits`             | Independent review of the exact head, CI green                                                                              |
| PR-G   | A photo group's name, note and location name what they replace                                                            | 7                       | The files have their own revision and lock                                             | PR-E and the owner's answer at the second stop point | Base `main`; branch `fix/edit-saved-values-one-way-groups`; subject `fix(edit-saved-values-one-way): refuse a group's name saved over a newer one`        | Independent review of the exact head, CI green                                                                              |
| PR-H   | Processing keeps what is typed when something else is saved                                                               | 8                       | The last page that holds a batch back                                                  | PR-F and PR-G                                        | Base `main`; branch `fix/edit-saved-values-one-way-processing`; subject `fix(edit-saved-values-one-way): keep what is typed on Processing through a save` | Independent review of the exact head, CI green                                                                              |
| PR-I   | Batch defaults can be tried again, and the old hooks go                                                                   | 9                       | Ends the time with two ways                                                            | PR-H                                                 | Base `main`; branch `fix/edit-saved-values-one-way-settings`; subject `fix(edit-saved-values-one-way): offer Try again for batch defaults`                | Independent review of the exact head, CI green                                                                              |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | 10                      | Closes the change once all delivered work has merged                                   | Every other bundle merged                            | Base `main`; branch `docs/edit-saved-values-one-way-archive`; subject `docs(edit-saved-values-one-way): sync specs and archive`                           | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge |

## 1. The store, and a Part's text

- PR delivery: PR-A.

- Outcome: Hold the edits of a Part's text in one store.

- Scope and approach: `frontend/src/edits/`, `useBatchStores`, `commit` in `Batch.tsx`, `PartEditor` and `PartDescriptionField`. See [the life of an edit](design.md#the-life-of-an-edit).

- Prerequisites: The trial's first PR has merged.

- Acceptance: Every requirement of the spec delta that a Part's text can show.

- TDD approach: The shared sequence test first, against a store that does nothing.

- Verification: The new unit tests, the component tests of `components/review/records`, type-check, lint and build. Each new test file is timed against its budget.

- Risks and decisions: Two ways to hold an edit exist until PR-I. `commit` must carry both.

- [ ] 1.1 Confirm the trial's rule as merged, and bring this design up to date with it.

- [ ] 1.2 RED: the seeded sequence test, and one failing test each for #1426 and #1900.

- [ ] 1.3 GREEN: the transitions, the store, `useSavedValue`, the notice, and the three definitions.

- [ ] 1.4 Let `commit` carry edits from the store, and send them again by comparing them.

- [ ] 1.5 Add the lint list with every file that still uses an old hook.

- [ ] 1.6 Update `frontend/ARCHITECTURE.md` with who owns an edit.

## 2. The other Records fields

- PR delivery: PR-B.

- Outcome: Move the other Records fields.

- Scope and approach: Sourcing, parameters, category, companies, templates, fills, company part, bought as and the Part decision.

- Prerequisites: Task 1.

- Acceptance: The same requirements for each field, and #1908.

- TDD approach: One failing test for #1908. The definitions' table test fails for each missing one.

- Verification: The component tests of `components/review/records`, and the tests of `records`.

- Risks and decisions: A category with its parameters is one value.

- [ ] 2.1 Settle what counts as one value for each form, and write it in the definition.

- [ ] 2.2 RED then GREEN: a choice whose new record was retired is still named (#1908).

- [ ] 2.3 Move each form, and give the Part decision a base.

- [ ] 2.4 Delete `useFieldDraft`, `useDraft` and `field-draft.ts`, and take these files off the lint list.

## 3. Records finished

- PR delivery: PR-C.

- Outcome: Finish Records, and take its unsaved work from the store.

- Scope and approach: `StockDetailsEditor`, `CatalogueDraftEditor`, `DraftOffers`, `KeptForm`, `RecordDetail` and `RecordsStage`.

- Prerequisites: Task 2.

- Acceptance: Unsaved work is kept, and the page knows all of it, for every form in Records.

- TDD approach: A failing test for the parent pick of #1931.

- Verification: The same component tests, and a keyboard check in a browser.

- Risks and decisions: `KeptForm` must still keep the focus and its notice.

- [ ] 3.1 RED then GREEN: a picked parent category counts as unsaved.

- [ ] 3.2 Move stock details and new catalogue records.

- [ ] 3.3 Take Records' unsaved work from the store, and remove the props that reported it.

- [ ] 3.4 Read every `useState` in Records, and record each one left and why.

- [ ] 3.5 Measure the [first stop point](design.md#when-to-stop), record it in `notes.md`, and ask the owner whether to go on.

## 4. The server compares lots and Parts

- PR delivery: PR-D.

- Outcome: The server compares lots, Parts and exclusions.

- Scope and approach: `contracts` and `intake-server/src/capture`. The forms send the base they hold now.

- Prerequisites: Task 3.

- Acceptance: A save never replaces a value the operator wasn't shown, for each value of this PR.

- TDD approach: PostgreSQL tests that save over a newer value, failing first.

- Verification: `pnpm contracts:check`, and the touched files with `pnpm db:intake test:files`.

- Risks and decisions: The agents write lots too, through their own checks. They must not need a base.

- [ ] 4.1 List every writer of a lot, a Part's choice and an exclusion, and say what each sends.

- [ ] 4.2 RED then GREEN: refuse each old base with `value_changed`, and write nothing.

- [ ] 4.3 Send bases from every caller, buttons included, and raise the client level.

- [ ] 4.4 Count how often a Part's whole choice asks in the agents' scripted run.

## 5. Review's lots

- PR delivery: PR-E.

- Outcome: Move Review's lots, and keep one open while it has an edit.

- Scope and approach: `ReviewWorkspace`, `DecisionPanel`, `QuickLotEdit`, `CaptureEditor`, `ExcludeLot` and `CompareMatches`. Bulk edit, Restructure and answers join the list.

- Prerequisites: Task 4.

- Acceptance: Unsaved work is kept, and values nobody edited stay current, in Review.

- TDD approach: #1905 reproduced first.

- Verification: The component tests of `components/review`, `components/operator` and `components/capture`, and a browser check.

- Risks and decisions: Lots remount on every save today, and something may count on it.

- [ ] 5.1 RED: an edit in a lot that another tab retires is lost (#1905).

- [ ] 5.2 GREEN: move the forms, and keep a lot open while it has an edit.

- [ ] 5.3 Find what relies on the remount and on holding a batch back, then remove both.

- [ ] 5.4 Delete `useFieldEdit` and `useInputReport`.

- [ ] 5.5 Measure the [second stop point](design.md#when-to-stop), and ask the owner whether to go on.

## 6. The Map and Examine

- PR delivery: PR-F.

- Outcome: The Map and Examine name what they replace.

- Scope and approach: `RegionStage`, `ReadingEdit`, `ObservationMove`, `ReviewMap`, and `evidence-observations.service.ts`.

- Prerequisites: Task 5.

- Acceptance: The same requirements for places, readings and picks.

- TDD approach: Failing tests for the other picks of #1931, and a PostgreSQL test for each new base.

- Verification: The touched component and PostgreSQL files.

- Risks and decisions: A region and its readings may be two values or one.

- [ ] 6.1 RED then GREEN: each pick counts as unsaved.

- [ ] 6.2 Add bases for a region's place and readings, and raise the client level.

- [ ] 6.3 Move the forms, and delete `useReplan`, `Replan` and `useRegionChoice`.

## 7. Photo groups

- PR delivery: PR-G.

- Outcome: A photo group's name, note and location name what they replace.

- Scope and approach: `EvidenceGroup`, `MediaTextEditor`, `GroupLocationControl`, and `media/edit.service.ts`.

- Prerequisites: Task 5.

- Acceptance: A save never replaces a value the operator wasn't shown, for a group.

- TDD approach: #1933 reproduced first.

- Verification: The touched component and PostgreSQL files.

- Risks and decisions: The name saves on leaving the field, so its notice must not take the focus.

- [ ] 7.1 RED then GREEN: a rename over another tab's is refused and asked about (#1933).

- [ ] 7.2 Add bases for a group's note and location, and raise the client level.

- [ ] 7.3 Move the forms, and remove the frozen revision.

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

- [ ] 8.3 Use one editor for instructions.

- [ ] 8.4 Let answers, messages and image choices join the list, then stop holding a batch back.

- [ ] 8.5 Add the mounted sequence test.

## 9. Settings, and the old hooks

- PR delivery: PR-I.

- Outcome: Batch defaults can be tried again, and the old hooks go.

- Scope and approach: `BatchDefaultsForm`, `BatchSettingsPanel` if it gains, and what is left of the old hooks.

- Prerequisites: Task 8.

- Acceptance: A save without an answer can be tried again as it was.

- TDD approach: #1404 reproduced first.

- Verification: The touched component files.

- Risks and decisions: The settings form may be better left alone.

- [ ] 9.1 RED then GREEN: Batch defaults offers Try again (#1404).

- [ ] 9.2 Decide with evidence whether the settings form's held values move, and record why.

- [ ] 9.3 Delete `useReportDirty`, `useDirtySources` and the lint list.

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
