# Implementation and delivery tasks

## Plan context

- Proposal: [proposal.md](proposal.md). Design: [design.md](design.md). Specs:
  - [processing-match](specs/processing-match/spec.md);
  - [approval-preparation](specs/approval-preparation/spec.md);
  - [header-workflow-status](specs/header-workflow-status/spec.md).
- Reuse recommendation: extend Match's own answer core, outcome revision and approval gate, with no new dependency (proposal, "Reuse and dependency assessment").
- Change name: `match-provisional-answers`. Index: BI-050.
- Before the first delivery PR, resolve PM-4 and PM-7 ([design, Risks and open decisions](design.md#risks-and-open-decisions)) with Mitch. The tasks are written to the recommendations.
- Prerequisites:
  - BI-048 (`match-with-examine`) PR-A merged: `match_advice`, `questionAnswerableNow`, `routeQuestion`, `operator_only` and tools `/2`.
  - BI-049 (`match-outcome-levels`) PR-A merged: the level and uncoded stock facts the provisional check reads.
  - BI-022's sync and archive before this change's sync: `processing-match` exists only as BI-022's delta, and this change's modified blocks copy its text.
- Dependents: BI-051 (`match-something-else-follow-ups`) needs PR-A merged; its sequence test extends task 3's generator.

## Completion and commit ordering

Complete and verify a checkbox action, then check it before committing the work it covers, staging `tasks.md` in the same commit. Review, publication, CI and merge actions stay unchecked until they happen.

## Task map and dependencies

| Task | Type | Prerequisites | Acceptance |
| --- | --- | --- | --- |
| 1. Provisional answers | Behaviour | BI-048 PR-A, BI-049 PR-A | processing-match: "Provisional answers…", "Provisional add stock…", "Questions Examine may not answer", "Decisions set stage modes"; header-workflow-status |
| 2. Confirm before approval | Behaviour | 1 | approval-preparation: "Examine's answers are listed…", "Confirm Examine's answers…"; processing-match: "Approval checks the lot's Match state" |
| 3. Sequence test: advice, provisional answers, Change and Confirm | Test | 1, 2 | State-table invariants in design |
| 4. Live VM check of a provisional answer | Qualification | 1–3 | Proposal outcome |
| 5. Sync specs and archive | Docs | 1–4, BI-048 and BI-049 archived, BI-022 archived | All |

## PR delivery map

| Bundle | Outcome and included work | Tasks | Why this boundary | Prerequisites and order | Branch and subject | Gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-A Provisional | Provisional answers, confirmation before approval, and their sequence test | 1, 2, 3 | A provisional answer must never be approvable unconfirmed, so it ships with the gate. Its limits read BI-049's level facts. | BI-048 PR-A and BI-049 PR-A merged. Base `main`. Migration: the immutable provisional and confirmation tables. | `feat/match-provisional-answers`; `feat(match-provisional-answers): let Examine answer provisionally, confirmed before approval` | `pnpm contracts:check`, intake fast tests, the Match answer and approval PG files, the frontend checks, task 3's seed search, a demo recording. Independent review, CI green. |
| PR-E Live VM check | A provisional answer and its confirmation on the agent VM | 4 | Needs every behaviour merged | PR-A merged; Mitch's go-ahead for the VM run. | `test/match-provisional-answers-live`; `test(match-provisional-answers): check a provisional answer on the agent VM` | The run record on the PR. |
| PR-Z Sync and archive | Sync the delta specs and archive the change | 5 | Closes the change | All merged; BI-048, BI-049 and BI-022 archived. | `docs/match-provisional-answers-archive`; `docs(match-provisional-answers): sync specs and archive` | Overlap check, strict validation, no unchecked box, review, CI green. |

PR-A takes the next free migration number when it is cut (`0069` is free today).

## 1. Provisional answers

- PR delivery: PR-A.
- Outcome: Examine's advice with `answer: true` becomes a provisional decision when conditions (a)–(c) hold. The decision's stage modes apply at once, and Change reruns the work. The activity popover counts a provisional answer as settled.
- Scope:
  - The provisional conditions in `processing/match/answers.ts`, reading BI-049's level and uncoded stock facts. New Part is advisory only (PM-7).
  - The answer core: `applyAnswers` with its locking moved to its callers, so `match_advice` calls it inside its own write-tool transaction after re-running every check.
  - The immutable `processing_match_provisional` table, with its migration.
  - The provisional card and Change in Processing › Match.
- Verification:
  - fast tests for each condition;
  - PG tests for settle and its modes (add stock skipping Research) in one transaction, an eligibility refusal committing advice only, refused for New Part, refused with uncoded stock `some` or `unknown`, each ordering in the design's transitions table, an operator-only question refused, and Change rerunning work;
  - frontend tests for the card, for a stale operator answer keeping the selection, and for the popover counting a provisional answer as settled.

- [ ] 1.1 RED: the tests above.
- [ ] 1.2 GREEN: conditions, record, card.
- [ ] 1.3 Refactor and run the checks.

## 2. Confirm before approval

- PR delivery: PR-A.
- Outcome: Review › Ready shows a live, non-blocking notice listing unconfirmed provisional answers, with Change, Confirm and Confirm all. Approval refuses `match_provisional_unconfirmed`, naming every unconfirmed lot.
- Scope:
  - The immutable `processing_match_confirmation` table, in task 1's migration, with the authenticated operator's ID.
  - The confirm route (Capture, then Match locks in lot-ID order), its pins and `match_provisional_changed`.
  - `provisionalRefusals`, called only from `requireMatchValidations` after `pinnedValidationRefusal`, which stays unchanged (`review/match-gate.ts`).
  - The notice in `ManualWorkspace`.
- Verification: PG tests for preparation succeeding with unconfirmed answers, Confirm writing a row and the live notice clearing, approval refused naming every lot and then allowed without a new preparation, a stale Confirm refused, and Change leaving the list; frontend tests for the notice.

- [ ] 2.1 RED: the tests above.
- [ ] 2.2 GREEN: route, refusal, notice.
- [ ] 2.3 Refactor and run the checks.

## 3. Sequence test: advice, provisional answers, Change and Confirm

- PR delivery: PR-A.
- Outcome: a seeded random sequence test over search settle (new, equivalent and replacing), advise, provisional answer, operator answer, Change, Confirm and Confirm all. It checks the design's state-table invariants, and `match-with-examine`'s advice invariants, after every step and injects Review events between the advice tool's read and its write.
- Verification: the test and a seed search of at least 500 seeds. It prints the seed and the sequence when it fails.

- [ ] 3.1 Write the generator and invariants.
- [ ] 3.2 Run the seed search, fixing or recording each failure as a regression.

## 4. Live VM check of a provisional answer

- PR delivery: PR-E.
- Outcome: one run on `bench-agent-m1-local`, after Mitch's go-ahead. Examine answers a question provisionally, and the operator confirms it before approval.
- Verification: the run record attached to the PR.

- [ ] 4.1 Ask Mitch for the go-ahead.
- [ ] 4.2 Run, and attach the record.

## 5. Sync specs and archive

- PR delivery: PR-Z.

- [ ] 5.1 Reconcile `tasks.md`.
- [ ] 5.2 Run `pnpm openspec:overlap --change match-provisional-answers`.
- [ ] 5.3 Sync the delta specs.
- [ ] 5.4 Record open items in `notes.md`, archive and update the index links.
