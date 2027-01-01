# Implementation and delivery tasks

## Plan context

- Change name: `keep-match-lots-answerable`.
- Related changes: [`drop-stale-amendments`](../archive/2026-12-30-drop-stale-amendments/), archived.
- Artifacts: [proposal](proposal.md), [design](design.md) and the delta specs under `specs/`.
- Reuse decision: Match's sweep, `staleAmendments`, the drop notice and Match's stored requests.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`.

## Task map and dependencies

| Task | Type             | Outcome                                                  | Prerequisites              |
| ---- | ---------------- | -------------------------------------------------------- | -------------------------- |
| 1    | Behaviour        | A question no answer is accepted for is replaced         | None                       |
| 2    | Behaviour        | An operator lot keeps its identifiers on a new Part      | None                       |
| 3    | Behaviour        | A lot that loses its photos takes none of Examine's keys | PR-B merged                |
| 4    | Sync and archive | Specs synced and change archived                         | PR-A, PR-B and PR-C merged |

## PR delivery map

| Bundle | Outcome and included work                 | Task/checklist coverage | Why this boundary is sensible                                                           | Prerequisites and merge order | Base, branch and subject                                                                                                                        | Verification and merge gates                       |
| ------ | ----------------------------------------- | ----------------------- | --------------------------------------------------------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| PR-A   | One rule for the amendments behind a lot  | Task 1                  | One rule fixes both issues                                                              | None                          | Base `main`; branch `fix/keep-match-lots-answerable`; subject `fix(keep-match-lots-answerable): replace questions no answer is accepted for`    | Checks in task 1, exact-head review, CI green      |
| PR-B   | Where an operator's identifiers come from | Task 2                  | Different code and a different rule from PR-A                                           | None                          | Base `main`; branch `fix/keep-operator-identifiers`; subject `fix(keep-match-lots-answerable): keep an operator's identifiers their own`        | Checks in task 2, exact-head review, CI green      |
| PR-C   | What a lot keeps when its photos leave    | Task 3                  | Split from PR-B, whose rule stands alone. Review kept finding cases in the photo orders | PR-B merged                   | Base `main`; branch `fix/keep-photo-less-lots`; subject `fix(keep-match-lots-answerable): take none of Examine's identifiers when photos leave` | Checks in task 3, exact-head review, CI green      |
| PR-Z   | Sync delta specs and archive the change   | Task 4                  | Closes the change once the work has merged                                              | PR-A, PR-B and PR-C merged    | Base `main`; branch `docs/keep-match-lots-answerable-archive`; subject `docs(keep-match-lots-answerable): sync specs and archive`               | Overlap check, strict validation, review, CI green |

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

- Outcome: an operator's identifiers survive a New Part decision, and one rule says which are theirs.

- Scope and approach: `keptIdentifiers`, `draftGives` and `operatorKeysNow` in `intake-server/src/processing/match/`, as DA-5 says.

- Prerequisites: None.

- Acceptance: the delta scenarios of "An operator's identifiers stay their own", except "All photos moved away", and of "An operator's correction outlives the draft that made it".

- TDD approach: a failing PostgreSQL case first.

- Verification: PostgreSQL cases for each scenario, and the seeded sequence `intake/operator-identifiers`.

- Risks and decisions: None.

- [x] 2.1 Reproduce #1324.

- [x] 2.2 Keep the operator's identifiers until the new Part confirms one.

- [x] 2.3 Use one rule for which identifiers are the operator's.

- [x] 2.4 Add the seeded sequence test and update the Match guide.

## 3. Take none of Examine's identifiers when photos leave

- PR delivery: PR-C.

- Outcome: Examine's and a note's keys never become the operator's, and a lot whose photos leave can always be decided or prepared.

- Scope and approach: `operatorKeysNow`, `correctionKeys` and the search requests in `intake-server/src/processing/match/`, as DA-6 says.

- Prerequisites: PR-B has merged.

- Acceptance: the delta scenario "All photos moved away", and those this task adds for the lot's decision and for a correction whose photos leave and come back.

- TDD approach: a failing PostgreSQL case for #1325 and for a fill decision that can't be prepared.

- Verification: those cases, and a seeded sequence of photos leaving and coming back between decisions, holds and corrections.

- Risks and decisions: only an add stock decision outlives the photos (DA-6).

- [ ] 3.1 Keep Examine's and a note's keys from becoming the operator's.

- [ ] 3.2 Keep an add stock decision in force, and ask again about a fill, saying why.

- [ ] 3.3 Keep an operator's correction while its lot's photos are away and after they come back.

- [ ] 3.4 Add the seeded sequence test and update the Match guide.

## 4. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: delta specs are merged into the main specs and the change is archived.

- Prerequisites: PR-A, PR-B and PR-C have merged.

- Verification: `pnpm openspec:overlap --change keep-match-lots-answerable`, strict validation and no unchecked box.

- [ ] 4.1 Reconcile `tasks.md` so every box outside this task is checked.

- [ ] 4.2 Run `pnpm openspec:overlap --change keep-match-lots-answerable`, then sync the delta specs into the main specs.

- [ ] 4.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup`.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`.
