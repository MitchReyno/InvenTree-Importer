# Implementation and delivery tasks

## Plan context

- Change name: `bi-005-purchase-order-support` (appears in every delivering branch and commit/PR subject).
- Related changes: [`bi-043-import-parity-with-cli`](../archive/2026-12-29-bi-043-import-parity-with-cli/proposal.md), [`bi-085-write-to-inventree-1-7`](../archive/2026-12-29-bi-085-write-to-inventree-1-7/proposal.md), [`bi-086-write-to-external-inventree-from-dev`](../archive/2026-12-29-bi-086-write-to-external-inventree-from-dev/proposal.md) and [`bi-084-write-as-signed-in-user`](../bi-084-write-as-signed-in-user/README.md).
- Artifacts: [proposal](proposal.md), [design](design.md) and the deltas under [`specs/`](specs/).
- Reuse decision: extend the app's own executor and plan version 5. The import archive's zip writer is chosen in task 7.
- Mitch agreed to the plan on 2026-12-29 and asked for task 1 to run on the existing local InvenTree. Task 8 still needs a yes before it writes there.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type                       | Outcome                                                                                                | Prerequisites                                                          |
| ---- | -------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| 1    | Investigation and fixtures | 1.7.8 order requests and replies recorded, and the plan corrected to match                             | None                                                                   |
| 2    | Transport                  | The transport can send and read each order request, and the fake answers as 1.7.8 does                 | 1                                                                      |
| 3    | Behaviour                  | A supplier drafted in Capture can be used by a Part                                                    | None; agree the order of work with whoever is fixing #1378             |
| 4    | Behaviour                  | A batch keeps its order settings, and preparation plans the order or says why it can't                 | 2 and 3                                                                |
| 5    | Behaviour                  | The runner makes, fills, issues, receives and completes an order, and settles every lost reply         | 4                                                                      |
| 6    | Interface                  | Batch settings, What will change and Added show the order, with the switch still disabled              | 5                                                                      |
| 7    | Behaviour                  | A round attaches one zip of the batch's evidence to its order                                          | 5 and 6                                                                |
| 8    | Qualification and release  | Orders proven on the local InvenTree 1.7, and the switch enabled                                       | 6, 7 and 9; #1378 fixed; Mitch's yes to writing to the local InvenTree |
| 9    | Behaviour                  | An operator can choose the supplier part a lot was bought as, and placeholder numbers identify nothing | 4                                                                      |
| 10   | Sync and archive           | Specs synced and change archived                                                                       | Every other PR merged                                                  |

## PR delivery map

| Bundle | Outcome and included work                                                                              | Task/checklist coverage | Why this boundary is sensible                                          | Prerequisites and merge order | Base, branch and subject                                                                                                                                      | Verification and merge gates                                                                                    |
| ------ | ------------------------------------------------------------------------------------------------------ | ----------------------- | ---------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| PR-A   | 1.7.8 order requests and replies recorded, and the plan corrected to match                             | Task 1                  | Evidence only; later PRs depend on what it finds                       | None                          | Base `main`; branch `test/bi-005-purchase-order-support-recordings`; subject `test(bi-005-purchase-order-support): record InvenTree 1.7.8 order behaviour`    | Recordings test, review, CI green                                                                               |
| PR-B   | The transport can send and read each order request, and the fake answers as 1.7.8 does                 | Task 2                  | One boundary with its own tests; nothing calls it yet                  | PR-A                          | Base `main`; branch `feat/bi-005-purchase-order-support-transport`; subject `feat(bi-005-purchase-order-support): send and read purchase orders`              | Unit and integration tests, review, CI green                                                                    |
| PR-C   | A supplier drafted in Capture can be used by a Part                                                    | Task 3                  | Fixes #1529, and is useful without the rest                            | None                          | Base `main`; branch `feat/bi-005-purchase-order-support-supplier-parts`; subject `feat(bi-005-purchase-order-support): use a new supplier for a Part`         | Unit, integration and page tests, demo recording, review, CI green                                              |
| PR-D   | A batch keeps its order settings, and preparation plans the order or says why it can't                 | Task 4                  | The plan's contents are one decision, and nothing is sent yet          | PR-B and PR-C                 | Base `main`; branch `feat/bi-005-purchase-order-support-prepare`; subject `feat(bi-005-purchase-order-support): plan a purchase order`                        | Unit, integration and flow tests, review, CI green                                                              |
| PR-E   | The runner makes, fills, issues, receives and completes an order, and settles every lost reply         | Task 5                  | The guarantees of D11 must be reviewed together                        | PR-D                          | Base `main`; branch `feat/bi-005-purchase-order-support-apply`; subject `feat(bi-005-purchase-order-support): write purchase orders`                          | Unit, integration, sequence at deep profile and flow tests, review, CI green                                    |
| PR-F   | Batch settings, What will change and Added show the order, with the switch still disabled              | Task 6                  | One set of pages to look at together                                   | PR-E                          | Base `main`; branch `feat/bi-005-purchase-order-support-pages`; subject `feat(bi-005-purchase-order-support): show purchase orders`                           | Page tests, demo recording, review, CI green                                                                    |
| PR-G   | A round attaches one zip of the batch's evidence to its order                                          | Task 7                  | Separate from the order's guarantees, and can be left out without harm | PR-F                          | Base `main`; branch `feat/bi-005-purchase-order-support-archive-file`; subject `feat(bi-005-purchase-order-support): attach the import archive`               | Unit, integration and flow tests, review, CI green                                                              |
| PR-I   | An operator can choose the supplier part a lot was bought as, and placeholder numbers identify nothing | Task 9                  | Only a planned order needs either, so they follow its preparation      | PR-D                          | Base `main`; branch `feat/bi-005-purchase-order-support-choices`; subject `feat(bi-005-purchase-order-support): choose the supplier part a lot was bought as` | Unit, integration and page tests, demo recording, review, CI green                                              |
| PR-H   | Orders proven on the local InvenTree 1.7, and the switch enabled                                       | Task 8                  | Nothing is offered to the operator before it is proven                 | PR-G and PR-I; #1378 fixed    | Base `main`; branch `feat/bi-005-purchase-order-support-enable`; subject `feat(bi-005-purchase-order-support): turn on purchase orders`                       | `pnpm dev:qualify` result on the PR, demo recording, review, CI green, Mitch's yes                              |
| PR-Z   | Sync delta specs into main specs and archive the change                                                | Task 10                 | Closes the change once all delivered work has merged                   | Every other bundle merged     | Base `main`; branch `docs/bi-005-purchase-order-support-archive`; subject `docs(bi-005-purchase-order-support): sync specs and archive`                       | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup |

## 1. Record InvenTree 1.7.8 order behaviour

- PR delivery: PR-A.

- Outcome: 1.7.8 order requests and replies recorded, and the plan corrected to match.

- Scope and approach: Use the existing local InvenTree 1.7.8, as Mitch chose, and record as its non-staff writer. Work only on records made for the recording, under names that say so, and remove them afterwards. A global setting is changed only for the case that needs it and put back at once, even after a failure. Nothing is started, stopped or reset. Commit trimmed recordings beside `intake-server/tests/fixtures/`'s 1.7 ones.

- Prerequisites: None.

- Acceptance: Each InvenTree fact in the proposal and design is confirmed or corrected from a recording.

- TDD approach: Investigation, so there is no RED step. The recordings test checks each fixture against the API schema.

- Verification: The recordings test; `pnpm lint:markdown`.

- Risks and decisions: A finding that contradicts the design changes the design and specs in this PR. D2 and D5 rest on it most.

- [x] 1.1 Note the server's version, settings and record counts. Record an order create with a tag, supplier number, date and currency, one with no number, and the lookup by tag, by search and by primary key.

- [x] 1.2 Record line creates: two of one supplier part, one refused, one with a pack size, and the list of an order's lines. Show whether a refused line can be stored.

- [x] 1.3 Record issue, receive and complete, each repeated, in the wrong state and with automatic completion on and off. For receive also record a barcode in use, no location, a zero price, a price in another currency, no packaging, a virtual Part and a custom status.

- [x] 1.4 Record a stock create that names an order and a supplier part, with and without a pack size, an order note, an order attachment, and the four global settings read by the reader and the writer. Show whether duplicating an order in InvenTree copies its tags.

- [x] 1.5 Remove the recording's own records, and check the settings and counts against 1.1.

- [x] 1.6 Correct the proposal, design and specs from what was recorded.

## 2. Order reads, sends and the fake

- PR delivery: PR-B.

- Outcome: The transport can send and read each order request, and the fake answers as 1.7.8 does.

- Scope and approach: `intake-server/src/inventory/`, `execution/effects/effects-capability.ts` and the test fake. Fixed paths and bodies, as the other sends. The read of a record's newest files and the note send also take an order. The provenance file on an order comes in task 5, with the database check it needs. Each fake behaviour cites the recording or InvenTree source it follows.

- Prerequisites: 1.

- Acceptance: The `inventory-target-protection` scenarios.

- TDD approach: RED: each refused shape reaches the fake today or has no operation.

- Verification: Touched unit tests and `intake-server/src/review/manual.integration.test.ts` (flow `target-protection`).

- Risks and decisions: The fake must not be kinder than the server.

- [x] 2.1 RED: add failing tests for each new read and send, and for every shape that must be refused.

- [x] 2.2 GREEN: add the reads, the sends and the `purchase_order` capability gate.

- [x] 2.3 Extend the fake with orders, lines, receiving and the settings, from task 1's recordings.

- [x] 2.4 Verify the scenarios and that no manifest digest of `/5` changed.

## 3. Supplier parts an order can use

- PR delivery: PR-C.

- Outcome: A supplier drafted in Capture can be used by a Part.

- Scope and approach: Contracts for a Part's supplier, Capture's settings save, `review/`, `execution/effects/catalogue-plan.ts` and Review's Records page. A supplier part may name a company create, as a manufacturer can.

- Prerequisites: None; agree the order of work with whoever is fixing #1378.

- Acceptance: The `review-records` scenarios of "A new supplier can be chosen for a Part".

- TDD approach: RED: a Part can't choose the batch's new supplier.

- Verification: Touched unit and integration tests, the page's tests, and `intake-server/tests/media/batch-settings-journey.functional.test.ts` in CI (flow `capture-references`).

- Risks and decisions: Overlaps the work on #1378 in how preparation reads suppliers.

- [x] 3.1 RED: add failing tests for choosing, listing, planning and later showing a drafted supplier.

- [x] 3.2 GREEN: let a supplier part name a drafted supplier, in contracts, Review and the plan.

- [x] 3.3 Keep a new supplier while a Part names it, whatever the settings choose.

- [x] 3.4 Verify the scenarios on a wide and a narrow page, and record a demo.

## 4. Settings and preparation

- PR delivery: PR-D.

- Outcome: A batch keeps its order settings, and preparation plans the order or says why it can't.

- Scope and approach: Contracts, `capture/settings-intent.service.ts`, `review/effects-plan.service.ts`, `execution/effects/effects-plan.ts` and a migration for the widened checks. The server refuses `purchase_order` in a save unless a test turns it on.

- Prerequisites: 2 and 3.

- Acceptance: The `approval-preparation` and `capture-inference-preferences` scenarios, and the save rules of `capture-batch-settings`.

- TDD approach: RED: a batch that asks for an order prepares a plan without one.

- Verification: The new `intake-server/src/review/prepare-selection.service.purchase-order.integration.test.ts` (flow `approval-prepare`), `intake-server/src/capture/capture-settings.integration.test.ts` (flow `capture-create-batch`), and unit tests for the encoder, line amounts and supplier part choice.

- Risks and decisions: A plan without an order must keep its exact bytes.

- [x] 4.1 RED: add failing tests for the settings, each block and warning, each row of D4's table, and a plan of each kind.

- [x] 4.2 GREEN: keep the settings, and refuse an edit to an order already made.

- [x] 4.3 GREEN: add `purchaseOrder` to the plan with its own digest, derive its steps, and widen the database checks.

- [x] 4.4 GREEN: prepare the order, its lines, packs, supplier parts, blocks and warnings. Placeholder numbers are made and recognised by one contracts helper.

- [x] 4.5 Verify the scenarios, and that a sealed plan with no order has the bytes it had before.

## 5. Apply and recovery

- PR delivery: PR-E.

- Outcome: The runner makes, fills, issues, receives and completes an order, and settles every lost reply.

- Scope and approach: `execution/effects/`, `review/round-outcomes.service.ts`, `review/provenance` and the guides beside them. A migration admits the new recovery kinds. Provenance covers the order, which needs a migration for the record files' model check and an entry in the sender's record reads.

- Prerequisites: 4.

- Acceptance: The `apply-execution` scenarios except the import archive.

- TDD approach: RED: the runner refuses a plan with an order.

- Verification: Integration tests for each row of D11, the seeded sequence test, `intake-server/src/review/manual-runner.functional.test.ts` in CI (flow `apply-cancel-recover`), and a new functional test for the new flow `apply-purchase-order`, added to `tooling/test-obligations/register.json`.

- Risks and decisions: A second order, line or item is the worst outcome. The sequence test exists to rule it out.

- [x] 5.1 RED: add failing tests for each write of D11: confirmed, refused, lost and found, lost and not found, and interrupted. A receive whose key is taken is refused in both of InvenTree's wordings.

- [x] 5.2 GREEN: apply the order, its note, lines, issue and completion, and remove `order_apply_unavailable`. A made-up supplier part has more than one prerequisite, so its body finds a manufacturer part by its key and not by their count. A new Part that is virtual isn't received.

- [x] 5.3 GREEN: apply receives and linked stock, and check the order and settings again before the first receive.

- [x] 5.4 Add the sequence test of the design's verification strategy, with events between the calls of one round.

- [x] 5.5 Add the outcomes, released claims and provenance for each new kind, and update `effects.md` and `claims.md`.

- [x] 5.6 Verify the scenarios, with a second round prepared and applied on the order the first one made, and add the new flow to the register.

## 6. Pages

- PR delivery: PR-F.

- Outcome: Batch settings, What will change and Added show the order, with the switch still disabled.

- Scope and approach: `frontend/src/components/capture/PurchaseOrderPreview.tsx`, `BatchSettingsPanel.tsx` and the Changes pages. Tests turn the switch on.

- Prerequisites: 5.

- Acceptance: The `changes-commit` scenarios and the rest of `capture-batch-settings`.

- TDD approach: RED: the settings can't be changed, and an order in a preparation isn't shown.

- Verification: Page tests, `frontend/src/App.capture-review.feature.test.tsx` (flow `capture-create-batch`) and `frontend/src/App.purchase-order.feature.test.tsx` (flow `apply-purchase-order`).

- Risks and decisions: Each recovery choice must say what it does in plain words.

- [x] 6.1 RED: add failing page tests for the settings, the preparation, the results and each recovery choice.

- [x] 6.2 GREEN: build the settings, the text shown once an order is made, and words for each refused save (`order_already_made`, which names the settings, `order_unsettled`, `order_ended`, `order_unreadable`, `order_number_too_long`). Add the words PR-E left to these pages, listed in `notes.md`.

- [x] 6.3 GREEN: show the order in What will change and Added, with This finishes the order.

- [x] 6.4 Verify on a wide and a narrow page, by keyboard, and record a demo.

## 7. Import archive

- PR delivery: PR-G.

- Outcome: A round attaches one zip of the batch's evidence to its order.

- Scope and approach: It is sent by the provenance files' sender (`execution/record-files/`), with the changes D12 lists and their migration. Preparation keeps the list. Compare a maintained zip package with a small store-only writer first, and record the choice in the design.

- Prerequisites: 5 and 6.

- Acceptance: The "Apply the import archive" scenarios, and the archive scenarios of the changed provenance requirements.

- TDD approach: RED: a round with an order attaches no archive.

- Verification: Unit tests for the bytes and for what is left out, integration tests, and `intake-server/src/review/manual-runner.functional.test.ts` in CI (flow `apply-attachments`).

- Risks and decisions: Memory while building a zip near the limit.

- [x] 7.1 Choose how the zip is written, and record the comparison.

- [x] 7.2 RED: add failing tests for equal bytes, files left out, a repeat with the same evidence, a failed upload, a lost one found by its bytes, and an order that gets both files.

- [x] 7.3 GREEN: seal the list, build and send the zip, and show what it holds and what it leaves out.

- [x] 7.4 Count the sender's own read of an order in a round's last read of it (`order-last-read.service.ts`), so an order it finds deleted isn't shown as it was before.

- [x] 7.5 Verify the scenarios.

## 8. Prove it and turn it on

- PR delivery: PR-H.

- Outcome: Orders proven on the local InvenTree 1.7, and the switch enabled.

- Scope and approach: `intake-server/src/dev/qualification/`, `tooling/inventree-dev/seed`, Batch settings, the server's refusal and the guides. The seed turns off automatic completion.

- Prerequisites: 6, 7 and 9; #1378 fixed; Mitch's yes to writing to the local InvenTree.

- Acceptance: Every new check passes on the local server, and an operator can turn the setting on.

- TDD approach: RED: the switch is disabled and the server refuses the setting.

- Verification: `pnpm dev:qualify`, and the flow tests of tasks 4 to 7 and 9 in CI.

- Risks and decisions: The local InvenTree is in use. Nothing is started, stopped or reset without asking.

- [x] 8.1 Add qualification checks: two rounds of one order, both receiving choices, each choice for a missing number, a lost reply for each write, and automatic completion on.

- [x] 8.2 Run them on the local InvenTree once Mitch agrees, and put the result on the PR.

- [x] 8.3 Enable the switch and remove the server's refusal. Pass Capture the order settings hook in `main.ts`, whatever the switch says, so an order can always be turned off. Set the seed, and tell the operator how to turn off automatic completion in the owning guide.

- [x] 8.4 Capture the brief `receive-against-existing-orders`, and link it from the design.

- [x] 8.5 Move the browser journeys' server to a deployment that can order, and add a journey that turns the order on, prepares it and adds it (flow `apply-purchase-order`).

## 9. Supplier part choice and placeholders

- PR delivery: PR-I.

- Outcome: An operator can choose the supplier part a lot was bought as, and placeholder numbers identify nothing.

- Scope and approach: Contracts, `processing/match/keys.ts`, `review/` and Review's Records page. The lot's choice is kept with its other choices. Match and every page that shows a supplier part number use task 4's placeholder helper.

- Prerequisites: 4.

- Acceptance: The `processing-match` scenarios, and those of `review-records` that task 3 doesn't cover.

- TDD approach: RED: a lot stopped by `order_supplier_part_unclear` has no choice to make, and Match uses a placeholder as a key.

- Verification: Touched unit and integration tests, and the page's tests.

- Risks and decisions: A choice that outlives its Part, number or supplier would put a lot on the wrong line.

- [x] 9.1 RED: add failing tests for the choice, each way it stops counting, and Match on a placeholder.

- [x] 9.2 GREEN: keep the lot's choice, use it in preparation, and show it in Records.

- [x] 9.3 GREEN: ignore placeholders in Match, and label them wherever a supplier part number is shown.

- [x] 9.4 Verify the scenarios on a wide and a narrow page, and record a demo.

## 10. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change bi-005-purchase-order-support`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 10.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 10.2 Run `pnpm openspec:overlap --change bi-005-purchase-order-support`, then sync the delta specs into the main specs.

- [ ] 10.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
