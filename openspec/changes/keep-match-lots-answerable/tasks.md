# Implementation and delivery tasks

## Plan context

- Change name: `keep-match-lots-answerable`.
- Related changes: [`drop-stale-amendments`](../archive/2026-12-30-drop-stale-amendments/), archived.
- Artifacts: [proposal](proposal.md), [design](design.md) and the delta specs under `specs/`.
- Reuse decision: Match's sweep, `staleAmendments`, the drop notice and Match's stored requests.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`.

## Task map and dependencies

| Task | Type             | Outcome                                          | Prerequisites        |
| ---- | ---------------- | ------------------------------------------------ | -------------------- |
| 1    | Behaviour        | A question no answer is accepted for is replaced | None                 |
| 2    | Behaviour        | An operator lot's identifiers keep their owner   | None                 |
| 3    | Sync and archive | Specs synced and change archived                 | PR-A and PR-B merged |

## PR delivery map

| Bundle | Outcome and included work                 | Task/checklist coverage | Why this boundary is sensible                 | Prerequisites and merge order | Base, branch and subject                                                                                                                     | Verification and merge gates                       |
| ------ | ----------------------------------------- | ----------------------- | --------------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| PR-A   | One rule for the amendments behind a lot  | Task 1                  | One rule fixes both issues                    | None                          | Base `main`; branch `fix/keep-match-lots-answerable`; subject `fix(keep-match-lots-answerable): replace questions no answer is accepted for` | Checks in task 1, exact-head review, CI green      |
| PR-B   | Where an operator's identifiers come from | Task 2                  | Different code and a different rule from PR-A | None                          | Base `main`; branch `fix/keep-operator-identifiers`; subject `fix(keep-match-lots-answerable): keep an operator's identifiers their own`     | Checks in task 2, exact-head review, CI green      |
| PR-Z   | Sync delta specs and archive the change   | Task 3                  | Closes the change once the work has merged    | PR-A and PR-B merged          | Base `main`; branch `docs/keep-match-lots-answerable-archive`; subject `docs(keep-match-lots-answerable): sync specs and archive`            | Overlap check, strict validation, review, CI green |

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

- Outcome: an operator's identifiers survive a New Part decision, and only theirs count as theirs.

- Scope and approach: `operatorKeysNow` in `intake-server/src/processing/match/match.service.ts`, as DA-5 and DA-6 say.

- Prerequisites: None.

- Acceptance: the delta scenarios of "An operator's identifiers stay their own".

- TDD approach: a failing PostgreSQL case for each issue first. One that can't happen is closed with the evidence.

- Verification: PostgreSQL cases for each scenario, and a seeded sequence of decisions, edits, notes and photo moves.

- Risks and decisions: DA-6 leaves what happens to the lot's decision to the reproduction.

- [ ] 2.1 Reproduce #1324 and #1325, and settle DA-6.

- [ ] 2.2 Keep the operator's identifiers until the new Part confirms one.

- [ ] 2.3 Keep Examine's and a note's keys from becoming the operator's.

- [ ] 2.4 Add the seeded sequence test and update the Match guide.

## 3. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: delta specs are merged into the main specs and the change is archived.

- Prerequisites: PR-A and PR-B have merged.

- Verification: `pnpm openspec:overlap --change keep-match-lots-answerable`, strict validation and no unchecked box.

- [ ] 3.1 Reconcile `tasks.md` so every box outside this task is checked.

- [ ] 3.2 Run `pnpm openspec:overlap --change keep-match-lots-answerable`, then sync the delta specs into the main specs.

- [ ] 3.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup`.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`.
