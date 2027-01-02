# Implementation and delivery tasks

## Plan context

- Change name: `settings-name-what-they-replace` (appears in every delivering branch and commit/PR subject).
- Related changes: see [proposal.md](proposal.md#change-identity-and-linked-items).
- Artifacts: [proposal.md](proposal.md), [design.md](design.md) and the [spec delta](specs/capture-batch-settings/spec.md).
- Reuse decision: the repository's `base` comparison, compared by value.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                                                     | Prerequisites         |
| ---- | ---------------- | --------------------------------------------------------------------------- | --------------------- |
| 1    | Fix              | The server refuses a setting or instruction whose base isn't saved any more | None                  |
| 2    | Fix              | One rule says how an edit stands and how long a permission lasts            | 1                     |
| 3    | Fix              | One merge decides what follows, what stays and what needs permission        | 2                     |
| 4    | Fix              | The page sends only what changed, and Keep permits one draft over one value | 3                     |
| 5    | Sync and archive | Specs synced and change archived                                            | Every other PR merged |

## PR delivery map

| Bundle | Outcome and included work                                                                                                 | Task/checklist coverage | Why this boundary is sensible                                                                  | Prerequisites and merge order | Base, branch and subject                                                                                                                                             | Verification and merge gates                                                                                                |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | The server refuses a setting or instruction saved over a newer one                                                        | 1                       | A strict contract changes on both sides at once; the page otherwise behaves as before          | None                          | Base `main`; branch `fix/settings-name-what-they-replace-server`; subject `fix(settings-name-what-they-replace): refuse a setting saved over a newer one`            | Independent review of the exact head, CI green                                                                              |
| PR-A2  | The rule for an edit's standing and a permission                                                                          | 2                       | Two functions that `edit-saved-values-one-way` needs before the merge is ready                 | PR-A merged                   | Base `main`; branch `fix/settings-name-what-they-replace-rule`; subject `feat(settings-name-what-they-replace): say how a form's value stands against what is saved` | Independent review of the exact head, CI green                                                                              |
| PR-B   | The merge of two clients' settings                                                                                        | 3                       | Pure functions that nothing calls yet, so the rule is reviewed before the page that follows it | PR-A2 merged                  | Base `main`; branch `fix/settings-name-what-they-replace-standing`; subject `feat(settings-name-what-they-replace): decide what each edit may replace`               | Independent review of the exact head, CI green                                                                              |
| PR-C   | Keep permits one draft over one value, and everything else follows (#1676, #1694, #1929)                                  | 4                       | The page's own logic, reviewed alone                                                           | PR-B merged                   | Base `main`; branch `fix/settings-name-what-they-replace`; subject `fix(settings-name-what-they-replace): keep only what the operator changed`                       | Independent review of the exact head, CI green                                                                              |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | 5                       | Closes the change once all delivered work has merged                                           | PR-C merged                   | Base `main`; branch `docs/settings-name-what-they-replace-archive`; subject `docs(settings-name-what-they-replace): sync specs and archive`                          | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge |

## 1. The server compares each setting

- PR delivery: PR-A.

- Outcome: the save and instruction edits carry bases, and the server compares them in the write's transaction.

- Scope and approach: `contracts` (edits, shared comparison, client level, test builder), `capture`, `operator-review` and the purchase order settings hook. See [the design](design.md#what-is-one-setting).

- Prerequisites: None.

- Acceptance: the server's comparison in the first two requirements of the spec delta, and the instructions requirement. Its scenario "Another client changed a different setting" comes with task 4.

- TDD approach: PostgreSQL cases that save over a newer value, failing before the comparison exists.

- Verification: contracts tests, `pnpm contracts:check`, `node tooling/ci/check-ledgers.cjs`, and the touched integration files with `pnpm db:intake test:files`.

- Risks and decisions: a replayed command must still give its first answer.

- [x] 1.1 Change both edits and add the shared comparison, with its tests, the client level and the test builder.

- [x] 1.2 RED then GREEN: refuse a stale setting, new record and instruction, and write nothing.

- [x] 1.3 Move the server's callers and tests to the new edits, and update the Capture and contracts guides.

- [x] 1.4 Keep the rule in one module that knows nothing about settings.

- [x] 1.5 Send the new edits from the page with the batch's values as bases, and the instructions with the text they were typed over. RED then GREEN: old instructions are refused over newer ones.

## 2. One rule for an edit's standing

- PR delivery: PR-A2.

- Outcome: two functions say how a form's value stands against what is saved, and how long a permission lasts.

- Scope and approach: `contracts/src/replaced-value.ts`. They know nothing about settings.

- Prerequisites: task 1.

- Acceptance: none of the spec delta alone. Task 4 makes it visible.

- TDD approach: unit tests of each result, with the caller's own comparison and with a change on its way.

- Verification: its unit file, both typechecks and `pnpm contracts:check`.

- Risks and decisions: nothing on the page calls them until task 3.

- [x] 2.1 Say how a value stands against what is saved, and what a permission still covers.

## 3. One merge decides what each edit may replace

- PR delivery: PR-B.

- Outcome: pure functions say what the form holds after a newer save, an edit or its own save.

- Scope and approach: a new `frontend/src/capture/settings-merge.ts`. Nothing calls the merge until task 4.

- Prerequisites: task 2.

- Acceptance: none of the spec delta alone. Task 4 makes it visible.

- TDD approach: unit tests of each setting with each side changed, and of each rule in [the design](design.md#the-page-holds-what-each-setting-was-taken-from).

- Verification: its unit and seeded files, the typecheck and `pnpm lint:unused`.

- Risks and decisions: the seeded test here runs the merge alone. Composing, retries and lost replies are tested with the page, in task 4.

- [x] 3.1 Merge the two clients' settings, one setting at a time.

- [x] 3.2 Run the merge with two clients and a logo in random order.

- [x] 3.3 Keep the upload out of the merge, so that a logo and a permission never overlap, and run the random orders with uploads that fail, hang, lose their answer or are dropped.

- [x] 3.4 RED then GREEN: refuse an edit to a new record that the settings wouldn't use, in contracts and on the server, so that the merge is always asked. Run every PostgreSQL file that saves one.

- [x] 3.5 RED then GREEN: compare, send and keep a supplier or location whole, with its new record, and remove the merging of two clients' details. Run the random orders with two new suppliers.

- [x] 3.6 RED then GREEN: compare, send and keep the purchase order whole too, so that each of the page's units is one of the server's settings. Run the random orders with an order and two new locations, and test or remove the two conditions in `settingsEdit` that no test covered.

## 4. The page names what each edit was made from

- PR delivery: PR-C.

- Outcome: the page sends only what changed, and Keep permits one draft over one value.

- Scope and approach: `settings-model.ts`, `save-queue.ts`, `BatchSettingsPanel.tsx`, `InstructionField.tsx`, `InstructionForm.tsx` and their ports. Keep edits to `Batch.tsx` and Processing small.

- Prerequisites: task 3.

- Acceptance: every requirement of the spec delta.

- TDD approach: a failing regression for #1676 and for #1694 first.

- Verification: the touched frontend tests, typecheck, lint and build, and each new or changed file's time against its budget.

- Risks and decisions: the seeded test's server cites the server code it follows.

- [x] 4.1 RED: reproduce #1676 and #1694 in the panel's tests.

- [x] 4.2 GREEN: the queue, the panel and the other instruction forms.

- [x] 4.3 Add the seeded sequence test of two clients, and the cases in the design's list of event orders.

- [x] 4.4 RED then GREEN: a second logo survives the refusal of an unconfirmed first (#1929).

- [x] 4.5 RED then GREEN: Keep waits for a logo and says so, an upload goes during a conflict, and one that hangs can be retried or dropped.

- [x] 4.6 RED then GREEN: an upload refused for other photos sends itself again, and lost access is offered before a conflict's choices.

- [x] 4.7 Follow the saved values whenever nothing is unsaved, at the same revision too.

- [ ] 4.8 RED then GREEN: a conflict over the supplier, location or purchase order names each detail that Keep would replace, a logo included, or says that it can't tell yet, and keeps what was typed.

## 5. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change settings-name-what-they-replace`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 5.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 5.2 Run `pnpm openspec:overlap --change settings-name-what-they-replace`, then sync the delta specs into the main specs.

- [ ] 5.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
