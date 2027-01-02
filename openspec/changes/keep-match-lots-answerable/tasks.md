# Implementation and delivery tasks

## Plan context

- Change name: `keep-match-lots-answerable`.
- Related changes: [`drop-stale-amendments`](../archive/2026-12-30-drop-stale-amendments/), archived.
- Artifacts: [proposal](proposal.md), [design](design.md) and the delta specs under `specs/`.
- Reuse decision: Match's sweep, `staleAmendments`, the drop notice and Match's stored requests.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`.

## Task map and dependencies

| Task | Type             | Outcome                                                                      | Prerequisites       |
| ---- | ---------------- | ---------------------------------------------------------------------------- | ------------------- |
| 1    | Behaviour        | A question no answer is accepted for is replaced                             | None                |
| 2    | Behaviour        | An operator lot keeps its identifiers on a new Part                          | None                |
| 3    | Behaviour        | An operator's correction stays until they withdraw it, and then goes         | PR-B merged         |
| 4    | Behaviour        | A lot that loses its photos takes none of Examine's keys                     | PR-C merged         |
| 5    | Behaviour        | A question offers the Part the lot is on                                     | PR-D merged         |
| 6    | Behaviour        | Photos alone don't ask about a decided lot again                             | PR-E merged, agreed |
| 7    | Behaviour        | Already imported is asked about again once it no longer holds                | PR-E merged         |
| 8    | Behaviour        | Match says when a Part it offers is inactive, and never misses the lot's own | PR-G merged         |
| 9    | Sync and archive | Specs synced and change archived                                             | PR-A to PR-H merged |

## PR delivery map

| Bundle | Outcome and included work                 | Task/checklist coverage | Why this boundary is sensible                                                           | Prerequisites and merge order | Base, branch and subject                                                                                                                                         | Verification and merge gates                       |
| ------ | ----------------------------------------- | ----------------------- | --------------------------------------------------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| PR-A   | One rule for the amendments behind a lot  | Task 1                  | One rule fixes both issues                                                              | None                          | Base `main`; branch `fix/keep-match-lots-answerable`; subject `fix(keep-match-lots-answerable): replace questions no answer is accepted for`                     | Checks in task 1, exact-head review, CI green      |
| PR-B   | Where an operator's identifiers come from | Task 2                  | The merge keeps the operator's values, which stands alone for lots they added           | None                          | Base `main`; branch `fix/operator-identifiers-and-corrections`; subject `fix(keep-match-lots-answerable): never let a finding replace an operator's identifiers` | Checks in task 2, exact-head review, CI green      |
| PR-C   | When an operator's correction stands      | Task 3                  | Corrections of lots Examine identified, whose faults `main` has too                     | PR-B merged                   | Base `main`; branch `fix/operator-corrections`; subject `fix(keep-match-lots-answerable): follow an operator's correction by one rule`                           | Checks in task 3, exact-head review, CI green      |
| PR-D   | What a lot keeps when its photos leave    | Task 4                  | Split from PR-B, whose rule stands alone. Review kept finding cases in the photo orders | PR-C merged                   | Base `main`; branch `fix/keep-photo-less-lots`; subject `fix(keep-match-lots-answerable): take none of Examine's identifiers when photos leave`                  | Checks in task 4, exact-head review, CI green      |
| PR-E   | The lot's own Part in a question          | Task 5                  | Adds an option and takes no question away                                               | PR-D merged                   | Base `main`; branch `fix/keep-decisions-when-photos-arrive`; subject `fix(keep-match-lots-answerable): offer the Part a lot is on when Match asks about it`      | Checks in task 5, exact-head review, CI green      |
| PR-F   | When a decision outlives new photos       | Task 6                  | It takes questions away, so it is agreed and reviewed by itself                         | PR-E merged, DA-8 agreed      | Base `main`; branch `fix/keep-decisions-until-examined`; subject `fix(keep-match-lots-answerable): keep a decision until Examine's reading contradicts it`       | Checks in task 6, exact-head review, CI green      |
| PR-G   | How long Already imported holds           | Task 7                  | One answer, with one rule for when it lapses                                            | PR-E merged                   | Base `main`; branch `fix/reopen-already-imported`; subject `fix(keep-match-lots-answerable): ask again once Already imported no longer holds`                    | Checks in task 7, exact-head review, CI green      |
| PR-H   | What a question says of a Part            | Task 8                  | Four small faults in the same few functions                                             | PR-G merged                   | Base `main`; branch `fix/inactive-part-offers`; subject `fix(keep-match-lots-answerable): say when a Part Match offers is inactive`                              | Checks in task 8, exact-head review, CI green      |
| PR-Z   | Sync delta specs and archive the change   | Task 9                  | Closes the change once the work has merged                                              | PR-A to PR-H merged           | Base `main`; branch `docs/keep-match-lots-answerable-archive`; subject `docs(keep-match-lots-answerable): sync specs and archive`                                | Overlap check, strict validation, review, CI green |

## 1. Replace a question no answer is accepted for

- PR delivery: PR-A.

- Outcome: whatever makes Match refuse an answer also gets the lot a new search, once.

- Scope and approach: `intake-server/src/processing/match/`, as DA-1 to DA-4 say.

- Prerequisites: None.

- Acceptance: the delta scenarios about questions, Check again and dropped amendments.

- TDD approach: a failing PostgreSQL case for each issue and for the sweep's loop, before the fix.

- Verification: `amendment-currentness.service.test.ts`, `stale-amendments.service.test.ts`, `match.service.released.integration.test.ts` and `identity-work.service.stale-outputs.integration.test.ts` with its `intake/answerable-questions` sequence, and `identity-work.service.integration.test.ts` with `intake/operator-lot-questions`.

- Risks and decisions: see the design's risks.

- [x] 1.1 Reproduce #1584, #1605 and the sweep's loop.

- [x] 1.2 Use one rule for the amendments behind a lot in answers, Check again, settlement and the sweep.

- [x] 1.3 Search a question again once while InvenTree is away.

- [x] 1.4 Tell sessions when a question's stale amendment is dropped.

- [x] 1.5 Add the seeded sequence test, and check that it catches each part of the rule being broken.

- [x] 1.6 Update the Match guide.

## 2. Keep an operator's identifiers their own

- PR delivery: PR-B.

- Outcome: the identifiers of a lot the operator added survive a New Part decision, and go when the operator takes them back.

- Scope and approach: `operator-identity.service.ts`, `keptIdentifiers` and `draftGives` in `intake-server/src/processing/match/`, as DA-5 says.

- Prerequisites: None.

- Acceptance: the delta scenarios of "An operator's identifiers stay their own", except "All photos moved away", for a lot Examine has never identified. Task 4 covers the rest.

- TDD approach: a failing PostgreSQL case first.

- Verification: PostgreSQL cases for each scenario, unit tests of every cell of DA-5's table, and the seeded sequences `intake/operator-identifiers` and `intake/operator-identity`.

- Risks and decisions: None.

- [x] 2.1 Reproduce #1324.

- [x] 2.2 Keep the operator's identifiers until the new Part confirms one.

- [x] 2.3 Use one rule for which of a draft's values are identifiers.

- [x] 2.4 Add the seeded sequence test and update the Match guide.

- [x] 2.5 Keep what Research found when only who gives an identifier changes, and test every cell of DA-5's table.

- [x] 2.6 Drop what Research found when the operator gives an alias or an earlier reading, and compare random orders with `main`.

- [x] 2.7 Enforce in the merge that no finding overrides the operator's MPN or manufacturer, which also fixes #1810, #1831 and #1856.

## 3. Follow an operator's correction by one rule

- PR delivery: PR-C.

- Outcome: a correction stays until the operator withdraws it, and a withdrawn one leaves a lot that can be answered and keeps what Research finds since.

- Scope and approach: `correction.service.ts`, `operatorIdentity` and `identityNow` in `intake-server/src/processing/match/`. A lapsed correction follows the rule of a lot the operator added, with no identifiers.

- Prerequisites: PR-B has merged.

- Acceptance: the delta scenarios this task adds for #1828, #1829 and #1830.

- TDD approach: the seeded sequence of corrections comes first, and finds the faults of #1828, #1829 and #1830 before they are fixed.

- Verification: PostgreSQL cases for each fault, and that sequence.

- Risks and decisions: None.

- [x] 3.1 Write the seeded sequence, and check that it finds the faults of #1828, #1829 and #1830.

- [x] 3.2 Use one rule for a correction with nothing left, and ask only whether the operator's own identifiers changed, as task 2 does for a lot they added (#1829).

- [x] 3.3 Keep a correction on the empty draft a New Part decision makes.

- [x] 3.4 Protect an MPN and manufacturer the operator confirmed on the draft of a lot Examine identified (#1861).

- [x] 3.5 Update the Match guide.

- [x] 3.6 Compare Examine's identity with the draft whenever it is searched, not only after an edit (#1880).

## 4. Take none of Examine's identifiers when photos leave

- PR delivery: PR-D.

- Outcome: Examine's and a note's keys never become the operator's, and a lot whose photos leave can always be decided or prepared.

- Scope and approach: `operatorKeysNow`, `correctionKeys` and the search requests in `intake-server/src/processing/match/`, as DA-6 says.

- Prerequisites: PR-C has merged.

- Acceptance: the delta scenario "All photos moved away", and those this task adds for the lot's decision and for a correction whose photos leave and come back.

- TDD approach: a failing PostgreSQL case for #1325 and for a fill decision that can't be prepared.

- Verification: those cases, and the seeded sequence of corrections with photos leaving and coming back between decisions and corrections.

- Risks and decisions: only an add stock decision outlives the photos (DA-6).

- [x] 4.1 Keep Examine's and a note's keys from becoming the operator's.

- [x] 4.2 Keep an add stock decision in force, and ask again about a fill, saying why.

- [x] 4.3 Keep an operator's correction while its lot's photos are away and after they come back.

- [x] 4.4 Remove `keptIdentifiers`' condition on lots Examine once identified, and cover #1324 for them.

- [x] 4.5 Have photos leave and come back in the seeded sequence of corrections, and update the Match guide.

- [x] 4.6 Keep an MPN the operator confirmed when only an alias of Examine's still gives it (#1909).

- [x] 4.7 Make the tests' operator-lot store follow the server where it didn't (#1899, #1910).

## 5. Offer the Part a lot is on

- PR delivery: PR-E.

- Outcome: any question Match's search asks of a lot on an existing Part offers to add its stock there, and that answer is kept.

- Scope and approach: `search.service.ts`, `questions.ts`, `outcome.ts`, `answers.service.ts` and `validation.service.ts` in `intake-server/src/processing/match/`, as DA-7 says.

- Prerequisites: PR-D has merged.

- Acceptance: the delta scenarios of "A question offers the Part the lot is on".

- TDD approach: a failing PostgreSQL case for #1936 first.

- Verification: PostgreSQL cases for each scenario, unit tests of the options, the words and validation, and the seeded sequence of corrections.

- Risks and decisions: no question is added or taken away, except for a chosen Part that is gone or inactive, which is asked about again.

- [x] 5.1 Reproduce #1936 and both cases of #1948.

- [x] 5.2 Read the lot's Part when a search didn't find it, and offer it.

- [x] 5.3 Keep the answer, and validate it.

- [x] 5.4 Cover a Part that was changed or cleared in Capture, or is gone or inactive in InvenTree.

- [x] 5.5 Check the rule in the seeded sequence, and update the Match guide.

## 6. Keep a decision until Examine's reading contradicts it

- PR delivery: PR-F. Not started: it waits for DA-8 to be agreed.

- Outcome: a lot the operator decided isn't asked about only because photos arrived, and is asked about whenever Examine's reading doesn't confirm their Part (#1948).

- Scope and approach: as DA-8 says.

- Prerequisites: PR-E has merged and DA-8 is agreed.

- Acceptance: delta scenarios written with the change, for each condition of DA-8.

- TDD approach: the three reproductions in the notes, and a contradicting reading for each condition.

- Verification: PostgreSQL cases for each, and photos arriving in the seeded sequence.

- Risks and decisions: the comparison with Examine's reading ships with it or not at all.

- [ ] 6.1 Agree DA-8, and write its delta scenarios.

- [ ] 6.2 Compare Examine's reading with the operator's Part when it publishes.

- [ ] 6.3 Keep the decision while only photos have arrived, and when the reading confirms it.

- [ ] 6.4 Cover both in the seeded sequence, and update the Match guide.

## 7. Ask again once Already imported no longer holds

- PR delivery: PR-G. It doesn't wait for task 6.

- Outcome: a lot left out for a round that never added it, or for photos it no longer has, is asked about (#1764, #1817).

- Scope and approach: `outcome.ts`, `questions.ts`, `settle.service.ts` and the sweep in `intake-server/src/processing/match/`, as DA-9 says.

- Prerequisites: PR-E has merged.

- Acceptance: the delta scenarios of "Already imported is a Match decision".

- TDD approach: a PostgreSQL case for each issue.

- Verification: those cases, with InvenTree away too, unit tests of the rule and the words, and leaving a lot out in the seeded sequence.

- Risks and decisions: Match asks where it would have started work on a lot left out, or left it out for good. No question is taken away.

- [x] 7.1 Search a lot left out for a round once that round is over, and ask.

- [x] 7.2 Ask about one left out for photos that have gone.

- [x] 7.3 Ask about one left out whenever Match would otherwise start work on it, and cover it in the seeded sequence.

- [x] 7.4 Say what changed, and update the Match guide.

## 8. Say when a Part Match offers is inactive

- PR delivery: PR-H.

- Outcome: the operator knows that a Part is inactive before stock goes to it (#1962), a question never misses the lot's Part (#1963), Images follows that Part's image (#1972), and a page names a Part one way (#1973).

- Scope and approach: `search.service.ts`, `questions.ts`, `outcome.ts`, `settle.service.ts`, `validation.service.ts` and `read.service.ts` in `intake-server/src/processing/match/`, the preparation's tree in `intake-server/src/review/`, and the Result's words in `frontend/src/processing/match-view.ts`, as DA-7 and DA-10 say.

- Prerequisites: PR-G has merged.

- Acceptance: the delta scenarios of "An inactive Part is offered as one" and "A question offers the Part the lot is on".

- TDD approach: a PostgreSQL case for each of the first three issues.

- Verification: those cases, a preparation before and after its Part is made inactive, unit tests of the rules and words, and inactive Parts in the seeded sequence.

- Risks and decisions: agreed with the coordinating session: one question is added, when a Part becomes inactive after the answer, and one option, for the lot's own inactive Part.

- [x] 8.1 Check that InvenTree takes stock for an inactive Part.

- [x] 8.2 Say that an offered Part is inactive, and ask once when it became so after the answer.

- [x] 8.3 Say so in Changes.

- [x] 8.4 Search again when the lot's Part was missed, and have Images follow its image.

- [x] 8.5 Name a Part one way, and use a Result that is true of each question.

- [x] 8.6 Correct DA-9's wording, found in review, and update the Match guide.

## 9. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: delta specs are merged into the main specs and the change is archived.

- Prerequisites: PR-A to PR-H have merged.

- Verification: `pnpm openspec:overlap --change keep-match-lots-answerable`, strict validation and no unchecked box.

- [ ] 9.1 Reconcile `tasks.md` so every box outside this task is checked.

- [ ] 9.2 Run `pnpm openspec:overlap --change keep-match-lots-answerable`, then sync the delta specs into the main specs.

- [ ] 9.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup`.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`.
