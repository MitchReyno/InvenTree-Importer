# Implementation and delivery tasks

## Plan context

- Change name: `one-answer-for-next-round` (appears in every delivering branch and commit/PR subject).
- Related changes: [`bi-049-match-outcome-levels`](../bi-049-match-outcome-levels/), [`bi-050-match-provisional-answers`](../bi-050-match-provisional-answers/) and [`keep-match-lots-answerable`](../keep-match-lots-answerable/).
- Artifacts: [`proposal.md`](proposal.md), [`design.md`](design.md), and the deltas for [`approval-preparation`](specs/approval-preparation/spec.md), [`changes-commit`](specs/changes-commit/spec.md) and [`review-workspace`](specs/review-workspace/spec.md).
- Reuse decision: take preparation's own rules out as one pure function. No new package.

The owner approved tasks 1 to 4 (PR-A to PR-D) on 2027-01-03, and chose the recommended answer to each of the [decisions](proposal.md#open-decisions-and-assumptions). Tasks 5 to 8 (PR-E to PR-H) aren't approved yet. Stop after PR-D and report to the owner.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                                   | Prerequisites           |
| ---- | ---------------- | --------------------------------------------------------- | ----------------------- |
| 1    | Fix              | A step that two rounds failed doesn't go quiet (#1952)    | None                    |
| 2    | Refactor         | Preparation and approval decide through one pure function | None                    |
| 3    | Fix              | Added offers what the next round would send (#1874)       | 2                       |
| 4    | Fix              | Every page agrees on which lots are ready (#1492)         | 3, and decision 3       |
| 5    | Fix              | A lot that preparing stopped isn't counted (#1437)        | 4, and decision 2       |
| 6    | Fix              | A round stops asking for a file nobody would send (#1859) | 1 and 3                 |
| 7    | Feature          | A file chosen after its lot was added is named (#1842)    | 6, and decision 1       |
| 8    | Fix              | An order's steps go by the order (#1951)                  | 1 and 3, and decision 4 |
| 9    | Sync and archive | Specs synced and change archived                          | Every other PR merged   |

## PR delivery map

| Bundle | Outcome and included work                                                                                                 | Task/checklist coverage | Why this boundary is sensible                                     | Prerequisites and merge order | Base, branch and subject                                                                                                                               | Verification and merge gates                                                                                                |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ----------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | A later round ends a step only while it made it or still asks                                                             | Task 1                  | The only one where work disappears. Small, and needs nothing else | None. Merges first            | Base `main`; branch `fix/one-answer-for-next-round-later-rounds`; subject `fix(one-answer-for-next-round): keep asking for a step two rounds failed`   | Sequence test, review, CI                                                                                                   |
| PR-B   | The pure function, called by preparation and approval                                                                     | Task 2                  | Moves code that decides writes, so it changes no behaviour at all | None                          | Base `main`; branch `refactor/one-answer-for-next-round-core`; subject `refactor(one-answer-for-next-round): decide a round in one function`           | Plan bytes unchanged in existing tests, review, CI                                                                          |
| PR-C   | Facts for pages, the comparison test, and Added's offers                                                                  | Task 3                  | The loader and the test need one real caller to prove them        | PR-B                          | Base `main`; branch `fix/one-answer-for-next-round-offers`; subject `fix(one-answer-for-next-round): offer what the next round would send`             | Comparison test, statement limits, review, CI                                                                               |
| PR-D   | Lots, Changes, the count and Batches use the same stops                                                                   | Task 4                  | One meaning of ready, switched everywhere at once                 | PR-C                          | Base `main`; branch `fix/one-answer-for-next-round-ready`; subject `fix(one-answer-for-next-round): agree on which lots are ready`                     | Feature tests, statement limits, review, CI                                                                                 |
| PR-E   | The last stopped preparation is shown after a reload, and its lot isn't counted                                           | Task 5                  | Needs a product choice, and adds to PR-D's list                   | PR-D                          | Base `main`; branch `fix/one-answer-for-next-round-stopped`; subject `fix(one-answer-for-next-round): leave a stopped lot out of the count`            | Feature test, review, CI                                                                                                    |
| PR-F   | What still wants a file comes from the function                                                                           | Task 6                  | Can silence a step, so it gets a review of its own                | PR-A, PR-C                    | Base `main`; branch `fix/one-answer-for-next-round-files`; subject `fix(one-answer-for-next-round): stop asking for files nobody would send`           | Sequence test, review, CI                                                                                                   |
| PR-G   | A file no round will send is named                                                                                        | Task 7                  | New behaviour that needs a product choice                         | PR-F                          | Base `main`; branch `feat/one-answer-for-next-round-late-files`; subject `feat(one-answer-for-next-round): name a file chosen after its lot was added` | Feature test, review, CI                                                                                                    |
| PR-H   | An order's steps                                                                                                          | Task 8                  | The hardest rules, and nothing waits for them                     | PR-A, PR-C. Merges last       | Base `main`; branch `fix/one-answer-for-next-round-orders`; subject `fix(one-answer-for-next-round): decide an order's steps by the order`             | Seeded order test, review, CI                                                                                               |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | Task 9                  | Closes the change once all delivered work has merged              | Every other bundle merged     | Base `main`; branch `docs/one-answer-for-next-round-archive`; subject `docs(one-answer-for-next-round): sync specs and archive`                        | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge |

Each fixing PR says `Fixes` for its own issue and removes that issue's TODOs.

## 1. A later round ends a step only while it made it or still asks

- PR delivery: PR-A.

- Outcome: #1952's three examples ask for the operator again.

- Scope and approach: `preparedAgain`, `takesUp` and `lastAfter` in `round-outcomes.service.ts`, and the same for an order's steps in `orderSteps`. [DR-6](design.md#dr-6-a-later-round-ends-a-step-only-while-it-made-it-or-still-asks-1952).

- Prerequisites: None.

- Acceptance: The scenarios "Later round failed too and its lot is excluded", "Later round failed a value two lots confirmed" and "Later round failed but still asks".

- TDD approach: The issue's three examples fail today, because neither round asks.

- Verification: `pnpm exec vitest run src/review/round-outcomes.service.test.ts`; `pnpm db:intake test:files` with `round-outcomes.service.integration.test.ts` and `prepare-selection.service.released-sequence.integration.test.ts`. Flows: `apply-run` and `apply-purchase-order`, covered by the sequence test and `prepare-selection.service.promised-orders.integration.test.ts`.

- Risks and decisions: Rounds that are quiet today can ask again. Reading each later round's answer must not add statements for each round beyond the one read of their journals.

- [ ] 1.1 Confirm that the current code still behaves as #1952 says.

- [ ] 1.2 RED: add the three examples, and the sequence test's rule that a step nobody made or answered for is always asked for by a round. Add a later round that had only some of the lots and kept the record as found: that must not answer for a lot it never had. Add an answer given by hand in the later round, one taken back, and one given before the earlier round's lot chose the value again. Add a later round that sent a split lot's file for one half and lost it.

- [ ] 1.3 GREEN: work the later rounds out newest first, and end a step by DR-6's rule.

- [ ] 1.4 Check every page that reads `prepared_again`, and correct `execution/claims.md`.

- [ ] 1.5 Remove both `TODO(#1952)` and run the owning checks.

## 2. One pure function decides a round

- PR delivery: PR-B.

- Outcome: `nextRound` decides what a round sends and what stops it. Preparation and approval call it.

- Scope and approach: a new `review/next-round/`. The five reads inside `stageScope` move to a loader, and its rules to the function. `prepare-selection.service.ts` keeps its locks, reads, journal and order of work. [DR-1](design.md#dr-1-one-pure-function-preparation-included).

- Prerequisites: None.

- Acceptance: Every plan, preview and refusal stays the same.

- TDD approach: A refactor, so existing tests are the baseline. Record which refusals and plan bytes they cover first, and add the missing ones before moving anything.

- Verification: unit tests beside the new files; `stage-preparation.integration.test.ts`, `prepare-selection.service.integration.test.ts`, `prepare-selection.service.catalogue.integration.test.ts` and `prepare-selection.service.promised-orders.integration.test.ts` with no expected value changed. Flow: `approval-prepare`.

- Risks and decisions: This code decides every write. No rule, message or order of issues may change in this PR.

- [ ] 2.1 List every refusal code preparation can give, with the fact behind it and the test that covers it.

- [ ] 2.2 Add characterisation tests for the codes that have none. Give every place that raises a stop its row of DR-4's table, with a test that checks each row against `checkedSelection`.

- [ ] 2.3 Move the reads to the loader and the rules to the function, one group at a time, with the tests green after each.

- [ ] 2.4 Make approval use the same call, and delete what both had.

- [ ] 2.5 Write the folder's README, correct `intake-server/ARCHITECTURE.md`, and run the owning checks.

## 3. Added offers what the next round would send

- PR delivery: PR-C.

- Outcome: an offer in Added matches what preparing that lot sends.

- Scope and approach: one read of Match's last searches for a batch, beside `batchMatchIn`; the decision in `validationStanding` split from its lock; the facts for pages; the comparison test; `may_prepare_again` from the function. Deletes `wouldSend`, `isFileSent`, `supplierMakerWant` and the body of `lotsToSend`. [DR-2](design.md#dr-2-who-reads-inventree-and-what-happens-when-that-is-old-or-fails), [DR-3](design.md#dr-3-some-checks-stay-with-preparation-alone) and [DR-10](design.md#dr-10-keeping-the-pages-cheap).

- Prerequisites: Task 2.

- Acceptance: The scenarios "New Part's lot split", "Part has another image" and "Fill answered as add stock", and every offer scenario already in the spec.

- TDD approach: The comparison test fails today on the cases in #1874.

- Verification: `next-round.parity.integration.test.ts`, `wanted-by.service.integration.test.ts` and `manual.service.read-counts.integration.test.ts` with lots that have been searched. Flows: `apply-run` and `approval-prepare`.

- Risks and decisions: If the statement limits can't be met, stop and change the plan.

- [ ] 3.1 Measure Changes, Lots and Batches with searched lots, and record the numbers on the PR.

- [ ] 3.2 RED: add the comparison test for offers, with #1874's cases as fixed examples beside the seeded ones.

- [ ] 3.3 GREEN: load the facts for pages and answer `may_prepare_again` from `asks`. Every read that preparation makes for a selection is made once for the batch, those of earlier rounds, drafts, companies and the order included. `asks` is given for an excluded lot and for one with no quantity, which `materialize` gives no effect.

- [ ] 3.4 Cover each kind of answer, `left_out` and a step on another manufacturer part included, with a fixed example.

- [ ] 3.5 Show when InvenTree was last checked, beside the offer.

- [ ] 3.6 Put DR-3's list in code, and make the comparison test fail on a code that is on neither side.

- [ ] 3.7 Delete the old rules, remove every `TODO(#1874)`, correct `claims.md` and run the owning checks.

## 4. Every page agrees on which lots are ready

- PR delivery: PR-D.

- Outcome: Capture, Lots, Ready to add, its count and Batches give one answer.

- Scope and approach: `operator-review/projection.service.ts`, `manual.service.ts`, `attention/projection.ts`, `inbox/projection.service.ts`, `frontend/src/changes/model.ts`, `frontend/src/operator/review-model.ts` and `frontend/src/processing/proposed-lots.ts`. Each loses its own rule. `ReadyToAdd.tsx` and `ReviewQueue.tsx` show the answer.

- Prerequisites: Task 3, for Match's facts, and decision 3.

- Acceptance: The scenarios under "One answer for a lot's next round", "Which lots count as ready to add", "What isn't known about InvenTree", "A lot stopped by an older look at InvenTree", "Lots says what would stop a lot", "Lots says which round has a lot", "Lot details" and "Preparation warning and blocking-issue gate".

- TDD approach: #1492's example: a reviewed lot with no stock image counts as ready today.

- Verification: the comparison test, now for stops too; `operator-review.integration.test.ts`; `App.capture-review.feature.test.tsx` and `App.navigation.feature.test.tsx`; the statement counts. Flows: `review-lots-records`, `batch-navigation` and `approval-prepare`.

- Risks and decisions: Decision 3, whether a lot may be marked reviewed first. Lots that count as ready today can stop counting.

- [ ] 4.1 RED: one table of lots, each with the answer every page should give, run against every place in the design's table that moves. Include a Part that got its image from an earlier round, and one that got it by hand. Show whether Examine always looks again by itself after `match_identity_stale`. Where nothing is at work, the lot waits for the operator.

- [ ] 4.2 GREEN: give `stops`, `notKnown` and `checkedAt` on the reads, and take ready from them on the server.

- [ ] 4.3 Show them on Lots and Ready to add, with links to where each is settled. Take Mark reviewed, the Blocking group and the counts from DR-4's table, in `DecisionPanel.tsx` and `ReviewWorkspace.tsx` too.

- [ ] 4.4 Say which round has a lot, in place of the text that tells the operator to inspect it. Keep the issue's code for tabs left open.

- [ ] 4.5 Delete the old rules, remove the readiness TODO for #1492, correct the architecture guides and run the owning checks.

## 5. A lot that preparing stopped

- PR delivery: PR-E.

- Outcome: the count leaves it out, and the page says why after a reload.

- Scope and approach: read the newest outcome in `manual_prepare_outcome` for each lot. [DR-8](design.md#dr-8-a-lot-that-preparing-stopped-1437).

- Prerequisites: Task 4, and decision 2.

- Acceptance: The scenarios "Stopped by a value that moved", "InvenTree didn't answer", "Stopped lot edited", "Same value confirmed again", "No attachment chosen after the stop" and "Two ticked lots clashed".

- TDD approach: #1437's example shows "Ready to add 1" today.

- Verification: an integration test beside the reading service; a feature test that reloads the page. Flow: `approval-prepare`.

- Risks and decisions: A stop that InvenTree no longer has stays shown until the lot is prepared again, and the page says so.

- [ ] 5.1 RED: add the six scenarios, one where Match searches again and one where the batch's settings are saved.

- [ ] 5.2 GREEN: read the last stopped preparation and its time, and leave its lots out of the count.

- [ ] 5.3 Replace the page's own memory of it, and run the owning checks.

## 6. Files nobody would send

- PR delivery: PR-F.

- Outcome: a round asks for a file only while a lot's choices still ask for it, as DR-5's table says.

- Scope and approach: `wantedBy` reads `asks` for files. Deletes `bringsFile`, `filesFor` and the file half of `same-change.ts`. Lots from a split, and lots with no Part, keep their rules. [DR-5](design.md#dr-5-four-questions-kept-apart).

- Prerequisites: Tasks 1 and 3.

- Acceptance: The scenarios "Picture chosen instead of the pages" and "Made manufacturer part without its whole PDF", and every file scenario already in the spec.

- TDD approach: #1859's example asks for the PDF today.

- Verification: `wanted-by.service.integration.test.ts`, the sequence test and the comparison test. Flow: `apply-run`.

- Risks and decisions: This can make a step go quiet, so the sequence test's rule from task 1 has to cover files first. Nothing ends because InvenTree has something like it.

- [ ] 6.1 Extend the sequence test with files chosen, cleared and cropped between rounds. Add excluded lots and lots with no quantity, which still want their files.

- [ ] 6.2 RED: add #1859's example, and the parts of #1988 that this settles.

- [ ] 6.3 GREEN: take what a lot wants of a file from `asks`, and let a round that made the change end it whichever lots it had.

- [ ] 6.4 Delete the old rules, remove the TODOs for #1859, edit #1988 to what is left, and run the owning checks.

## 7. A file chosen after its lot was added

- PR delivery: PR-G.

- Outcome: the lot and its round name the file, and say where to add it.

- Scope and approach: [DR-9](design.md#dr-9-a-file-chosen-after-its-lot-was-added-1842). The words follow `frontend/src/records/round-standing.ts`.

- Prerequisites: Task 6, and decision 1.

- Acceptance: The scenarios under "A file chosen after its lot was added".

- TDD approach: #1842's example says nothing today.

- Verification: an integration test for the answer, and a feature test for the lot and the round. Flow: `apply-run`.

- Risks and decisions: Adding the file in InvenTree by hand doesn't end it unless the operator can say so. #1702 keeps such an answer for a step of a round, and this file has none. Decide here whether to keep one for it. The page says what ends it.

- [ ] 7.1 RED: add every scenario, both for images included, and one for a lot's own photo. Where several rounds each had the last say for a lot of one Part, only the newest asks.

- [ ] 7.2 GREEN: list the files no round will send, on the lot and on its last round, and give `roundNeed` and attention a word for a round that asks only for that.

- [ ] 7.3 Remove the TODO for #1842, and run the owning checks.

## 8. An order's steps go by the order

- PR delivery: PR-H.

- Outcome: a round asks for its order's steps only while the order needs them.

- Scope and approach: [DR-7](design.md#dr-7-an-orders-steps-belong-to-the-order-1951). Deletes `order-step.ts` and the order's own path in `round-outcomes.service.ts`. Starts from the seeded order test in commit `3de1b8e7e`.

- Prerequisites: Tasks 1 and 3, and decision 4.

- Acceptance: The scenarios "Order finished by another lot's round", "Order refused and its lots excluded", "Order complete without its note" and "Order nobody has read", and each case in #1951.

- TDD approach: The seeded test from `3de1b8e7e` fails on `main`.

- Verification: that seeded test; `prepare-selection.service.promised-orders.integration.test.ts`; `App.purchase-order.feature.test.tsx`. Flow: `apply-purchase-order`.

- Risks and decisions: If two reviews in a row find the same kind of problem, stop, leave #1951 open and tell the owner.

- [ ] 8.1 Write down each order step's rule as a table in `next-round/README.md`, before any code. A step ends only for the order it was for, since turning the order off and on starts another.

- [ ] 8.2 RED: bring the seeded test over, and add #1951's seven cases.

- [ ] 8.3 GREEN: decide the order's steps by DR-7.

- [ ] 8.4 Delete the old rules, remove the TODOs for #1951, correct `claims.md` and run the owning checks.

## 9. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change one-answer-for-next-round`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 9.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 9.2 Run `pnpm openspec:overlap --change one-answer-for-next-round`, then sync the delta specs into the main specs.

- [ ] 9.3 Record final open items in `notes.md`, archive the change and repair active links to its new path. Close #1990 if nothing of it is left.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
