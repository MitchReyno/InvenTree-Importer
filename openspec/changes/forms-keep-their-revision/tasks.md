# Implementation and delivery tasks

## Plan context

- Change name: `forms-keep-their-revision` (appears in every delivering branch and commit/PR subject).
- Related changes: `evidence-selection-lifetime` owns file selections. `bi-081-split-processing-workspace-batch-and-app` moves code in the same files; its PR-B and this change's PR-D shouldn't be open together.
- Artifacts: [proposal](proposal.md), [design](design.md) and the delta specs under `specs/`.
- Reuse decision: extend `Replan`, `useFieldDraft` and `useRetainedCommand`; no new dependency.
- Source to reuse: branch `fix/batch-page-read-order` (#1674, closed) holds the simulated server and the sequence tests. Delete it once PR-D has merged, or keep it if #1698 is being worked on.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                                                                         | Prerequisites             |
| ---- | ---------------- | ----------------------------------------------------------------------------------------------- | ------------------------- |
| 1    | Behaviour        | Capture's settings and instructions are never saved over values they didn't show (#1676, #1694) | #1686 merged              |
| 2    | Behaviour        | Processing's edits carry their base and are planned again when it still holds (#1307, #1317)    | PR-A merged               |
| 3    | Behaviour        | Review, Records, Map and Capture edits carry their base, and it becomes required (#1696, #1558) | PR-B merged               |
| 4    | Behaviour        | Commands are repeated as sent until answered (#1695, #1561)                                     | PR-C merged               |
| 5    | Sync and archive | Specs synced and change archived                                                                | Every other bundle merged |

## PR delivery map

| Bundle | Outcome and included work                                                                                                 | Task/checklist coverage | Why this boundary is sensible                                                              | Prerequisites and merge order | Base, branch and subject                                                                                                                                 | Verification and merge gates                                                                                                |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------ | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | Capture's settings and instructions are never saved over values they didn't show (#1676, #1694)                           | Task 1                  | Saved data is lost today; one panel with its own queue                                     | #1686 merged                  | Base `main`; branch `fix/forms-keep-their-revision-settings`; subject `fix(forms-keep-their-revision): save only what was changed in the batch settings` | The task's checks, a clean exact-head review and green CI                                                                   |
| PR-B   | Processing's edits carry their base and are planned again when it still holds (#1307, #1317)                              | Task 2                  | Adds the base and its check on one page, so the rule is reviewed before every form uses it | PR-A merged                   | Base `main`; branch `fix/forms-keep-their-revision-processing`; subject `fix(forms-keep-their-revision): save a correction after an unrelated change`    | The task's checks, a clean exact-head review and green CI                                                                   |
| PR-C   | Review, Records, Map and Capture edits carry their base, and it becomes required (#1696, #1558)                           | Task 3                  | The same rule for every other caller, then the type that finds a missed one                | PR-B merged                   | Base `main`; branch `fix/forms-keep-their-revision-review`; subject `fix(forms-keep-their-revision): never save over a change the operator didn't see`   | The task's checks, a clean exact-head review and green CI                                                                   |
| PR-D   | Commands are repeated as sent until answered (#1695, #1561)                                                               | Task 4                  | Commands, not edits; needs nothing from PR-B or PR-C but shares their sequence test        | PR-C merged                   | Base `main`; branch `fix/forms-keep-their-revision-commands`; subject `fix(forms-keep-their-revision): repeat an unanswered command as it was sent`      | The task's checks, a clean exact-head review and green CI                                                                   |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | Task 5                  | Closes the change once all delivered work has merged                                       | Every other bundle merged     | Base `main`; branch `docs/forms-keep-their-revision-archive`; subject `docs(forms-keep-their-revision): sync specs and archive`                          | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge |

## 1. Capture's settings and instructions

- PR delivery: PR-A.

- Outcome: a save never replaces a saved value the operator didn't see or change.

- Scope and approach: `BatchSettingsPanel`, `settings-model.ts` and the queue. After "Keep my edits", the settings that differ from the batch they were loaded from go over the newer one, and the rest come from it. The instructions field is read-only until it shows the instructions of the revision a save would name.

- Prerequisites: #1686 merged.

- Acceptance: both requirements in `capture-batch-settings`.

- TDD approach: a failing test for #1694 and for each of the three routes in #1676.

- Verification: the named test files, frontend typecheck, lint and `pnpm test:obligations` locally; the full tiers in CI.

- Risks and decisions: the operator's own saves must not lock the instructions, or typing would stop after each autosave.

- [ ] 1.1 Set #1676 and #1694 to In progress. Confirm both on current `main`. If #1694 can't happen, close it with the evidence and drop its part.

- [ ] 1.2 RED: another client's note replaced after "Keep my edits"; one failing test for each route in #1676; and one that the operator's own save leaves the instructions editable.

- [ ] 1.3 GREEN: rebuild the kept settings from the newer batch, and hold the field at every `queue.reset` and `queue.rebase`.

- [ ] 1.4 Extend `App.capture-review.feature.test.tsx` with a kept save over another client's change, then the panel's order test with a second client's settings and with late, failed and missing review reads.

## 2. Edits on Processing carry their base

- PR delivery: PR-B.

- Outcome: a correction or answer names the batch its first change was made on, and is saved after a change that doesn't touch it.

- Scope and approach: add `EditBase` and `useFormBase`; `edit` accepts a base beside today's arguments until PR-C; compare `depends` before a resend; name what changed when it differs; compare retries by what was asked.

- Prerequisites: PR-A merged.

- Acceptance: `live-updates`, "An edit belongs to the read it started from", for Processing, and the identity scenario of "An unanswered command is repeated as sent".

- TDD approach: failing scenarios for #1307 and #1317 first, then the seeded sequence.

- Verification: the named test files, frontend typecheck, lint and `pnpm test:obligations` locally; the full tiers in CI.

- Risks and decisions: an edit is sent again only after a definite refusal, never after a lost reply.

- [ ] 2.1 Set #1307 and #1317 to In progress. List what each edit on Processing depends on.

- [ ] 2.2 RED: a correction refused after an unrelated agent write; an unchanged identity answer refused as different; a correction whose own reading changed, saved only on the second press.

- [ ] 2.3 GREEN: the base, the comparison and the message.

- [ ] 2.4 Bring over the simulated server, check each behaviour it models against the server code it cites, and add the seeded sequence. Move #1686's follow tests onto it, so that a start changes the next Processing read, split lots name their predecessor and carry quantities, a saved answer keeps the value given, and the sequence waits on query settlement.

- [ ] 2.5 Remove the `TODO(#1307)` and `TODO(#1317)` markers.

## 3. Every other edit carries its base

- PR delivery: PR-C.

- Outcome: no edit from the batch page replaces a saved value the operator wasn't shown.

- Scope and approach: move the starting list's PR-C rows, then make the base required, delete the old arguments and add the lint rule for `pressedOn`. Move the callers the compiler finds. Pass Review's banner whether something unsaved holds the page back.

- Prerequisites: PR-B merged.

- Acceptance: `live-updates`, "An edit belongs to the read it started from" and "Only a change held back is announced", and `review-records`, "Record-level edits with stated scope".

- TDD approach: #1696's two orders and #1558 first, each failing.

- Verification: the named test files, frontend typecheck, lint and `pnpm test:obligations` locally; the full tiers in CI.

- Risks and decisions: a whole-lot editor sends every field, so its plan must take the unchanged ones from the newer batch.

- [ ] 3.1 Reproduce #1696, for a move and for "Same item as…", and #1558 with failing tests. If #1696 can't happen, close it with the evidence and narrow this task to the required base. Set those that do to In progress.

- [ ] 3.2 RED: a lot edit and a record edit refused after an unrelated agent write; a second save that restores a lot's older quantity; a real change by another client still announced under a draft.

- [ ] 3.3 GREEN: move each form, then make the base required.

- [ ] 3.4 Add the lint rule, with tests of what it refuses and allows, and type tests for the base.

- [ ] 3.5 Add these edits to the sequence, and to the tests the design names for the core flows.

## 4. Commands are repeated as sent

- PR delivery: PR-D.

- Outcome: a command whose reply was lost runs once.

- Scope and approach: add the owner to `Batch` and `CommandKey` to the page's Processing, operator and manual clients; move the starting list's PR-D rows; hold the page on its batch while one is unanswered; lock the controls it was made from.

- Prerequisites: PR-C merged. It needs no code of PR-B or PR-C.

- Acceptance: `live-updates`, "An unanswered command is repeated as sent".

- TDD approach: #1695's three commands and #1561 first, each failing.

- Verification: the named test files, frontend typecheck, lint and `pnpm test:obligations` locally; the full tiers in CI.

- Risks and decisions: a command never answered must leave a way out: press again, or reload the page.

- [ ] 4.1 Reproduce #1695 for each of its three commands, and #1561, with failing tests. If neither can happen, close them with the evidence and drop this pull request. Set those that do to In progress.

- [ ] 4.2 RED: a Prepare repeated while the first still runs, then again once it is done; one repeated after another tab was opened; a newer batch read while an approval is unanswered.

- [ ] 4.3 GREEN: the owner, then each command.

- [ ] 4.4 Add type tests for `CommandKey`, and commands to the sequence, and to the tests the design names for the core flows.

## 5. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change forms-keep-their-revision`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 5.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 5.2 Run `pnpm openspec:overlap --change forms-keep-their-revision`, then sync the delta specs into the main specs.

- [ ] 5.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
