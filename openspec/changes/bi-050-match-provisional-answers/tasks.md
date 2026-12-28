# Implementation and delivery tasks

## Plan context

- Proposal: [proposal.md](proposal.md). Design: [design.md](design.md). Specs:
  - [processing-match](specs/processing-match/spec.md);
  - [approval-preparation](specs/approval-preparation/spec.md);
  - [header-workflow-status](specs/header-workflow-status/spec.md).
- Reuse recommendation: share Match's own answer decision logic, outcome revision and approval gate, with no new dependency (proposal, "Reuse and dependency assessment").
- Change name: `bi-050-match-provisional-answers`. Legacy ID: BI-050.
- Before the first delivery PR, resolve PM-4 and PM-7 ([design, Risks and open decisions](design.md#risks-and-open-decisions)) with Mitch. The tasks are written to the recommendations.
- Prerequisites:
  - BI-048 (`bi-048-match-with-examine`) PR-A merged: `match_advice`, `questionAnswerableNow`, `routeQuestion`, `operator_only`, tools `/2` and the base sequence generator task 3 extends.
  - BI-049 (`bi-049-match-outcome-levels`) PR-A merged: the level and uncoded stock facts the provisional check reads. This change doesn't use BI-049's level effects, and its sync doesn't wait for BI-049's archive, which waits on them: this change's requirements describe the facts they read in their own words, and no requirement is modified by both changes.
  - BI-022's sync and archive before this change's sync: `processing-match` exists only as BI-022's delta, and this change's modified blocks copy its text.
- Dependents: BI-051 (`bi-051-match-something-else-follow-ups`) needs PR-A merged; its sequence test extends task 3's generator.

## Completion and commit ordering

Complete and verify a checkbox action, then check it before committing the work it covers, staging `tasks.md` in the same commit. Review, publication, CI and merge actions stay unchecked until they happen.

## Task map and dependencies

| Task                                                              | Type          | Prerequisites                         | Acceptance                                                                                                                                                                                                             |
| ----------------------------------------------------------------- | ------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Provisional answers                                            | Behaviour     | BI-048 PR-A, BI-049 PR-A              | processing-match: "Provisional answers…", "Provisional add stock…", "Only a complete batch-code lookup clears the lot's code", "Questions Examine may not answer", "Decisions set stage modes"; header-workflow-status |
| 2. Confirm before approval                                        | Behaviour     | 1                                     | approval-preparation: "Examine's answers are listed…", "Confirm Examine's answers…"; processing-match: "Approval checks the lot's Match state"                                                                         |
| 3. Sequence test: advice, provisional answers, Change and Confirm | Test          | 1, 2                                  | State-table invariants in design                                                                                                                                                                                       |
| 4. Live VM check of a provisional answer                          | Qualification | 1–3                                   | Proposal outcome                                                                                                                                                                                                       |
| 5. Sync specs and archive                                         | Docs          | 1–4, BI-048 archived, BI-022 archived | All                                                                                                                                                                                                                    |

## PR delivery map

| Bundle                | Outcome and included work                                                                                                                                                 | Tasks   | Why this boundary                                                                                                           | Prerequisites and order                                                                                        | Branch and subject                                                                                                                             | Gates                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PR-A Provisional      | Provisional answers, confirmation before approval, and their sequence test                                                                                                | 1, 2, 3 | A provisional answer must never be approvable unconfirmed, so it ships with the gate. Its limits read BI-049's level facts. | BI-048 PR-A and BI-049 PR-A merged. Base `main`. Migration: the immutable provisional and confirmation tables. | `feat/bi-050-match-provisional-answers`; `feat(bi-050-match-provisional-answers): let Examine answer provisionally, confirmed before approval` | `pnpm contracts:check`; `pnpm test:intake` (fast, including `src/processing/match/*.test.ts` and `src/processing/match/work.test.ts`); the PG files `src/processing/match/settle.service.integration.test.ts`, `tests/functional/pg/processing/match-provisional.test.ts` (new: the production-role guard and commit tests), `src/review/match/match-gate.service.preparation.integration.test.ts` and `src/review/manual.functional.test.ts` (approval gate), and `tests/functional/pg/processing/match-provisional-sequence.test.ts` (task 3, with its 500-seed search), each run alone with `pnpm --filter @invimport/intake-server exec tsx --test --test-global-setup=tests/support/global-setup.ts <file>` (the full tier runs in CI); `pnpm typecheck`, `pnpm lint:frontend`, `pnpm test:frontend`, `pnpm build`; a demo recording. Independent review, CI green. |
| PR-E Live VM check    | A provisional answer and its confirmation on the agent VM                                                                                                                 | 4       | Needs every behaviour merged                                                                                                | PR-A merged; Mitch's go-ahead for the VM run.                                                                  | `test/bi-050-match-provisional-answers-live`; `test(bi-050-match-provisional-answers): check a provisional answer on the agent VM`             | The run record on the PR.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| PR-Z Sync and archive | Sync the delta specs and archive the change. After this pull request merges into `main`, remove its worktrees and local branches. The change is fully archived only then. | 5       | Closes the change                                                                                                           | All merged; BI-048 and BI-022 archived.                                                                        | `docs/bi-050-match-provisional-answers-archive`; `docs(bi-050-match-provisional-answers): sync specs and archive`                              | Overlap check, strict validation, no unchecked box, after this pull request merges into `main`, its worktrees and local branches are removed and the change is fully archived, review, CI green.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

PR-A takes the next free migration number when it is cut (`0069` is free today).

## 1. Provisional answers

- PR delivery: PR-A.

- Outcome: Examine's advice with `answer: true` becomes a provisional decision when conditions (a)–(c) hold. The decision's stage modes apply at once, and Change reruns the work. The activity popover counts a provisional answer as settled.

- Scope:
  - The provisional conditions in `processing/match/answers.ts`, reading BI-049's level and uncoded stock facts; a level `ambiguous`, `unresolved` or `unknown` refuses. New Part is advisory only (PM-7).
  - The shared decision logic extracted from `applyAnswers` (`plan`, `questionAnswerableNow`, the binding decision from `bindTarget`, `recordAnswer` and `settleAnswer`), taking a binding port. `applyAnswers` keeps `lockCaptureForOperatorCommand` and passes its `OperatorCommandScope`, unchanged in behaviour.
  - `provisionalBindAndSettle`, called by `match_advice` inside its write-tool transaction after re-running every check, with a `ProvisionalBindPort` built from the tool wrapper's locked Capture: relink one lot to the decided Part's subject, retain Match's read as its observation, commit one `match_provisional_decision` command.
  - `grantAgentWriter` (`processing/grants.ts`): `INSERT` on `processing_match_answer`, `processing_match_outcome` and `processing_match_provisional`, and the Capture columns the bind writes that `grantCaptureAgentWrites` lacks, listed here from `bindTarget` before the grant is written.
  - The immutable `processing_match_provisional` table, with the `decision` and `part_pk` it authorises, and the database guard on agent-writer answers, with their migration: an immediate trigger on the provisional row (question open, not `operator_only`, the advice's option matching `decision`, `part_pk` the question's one Part candidate), checked when `provisionalBindAndSettle` inserts it before `recordAnswer` and `closeQuestion`; and a deferred constraint trigger for the answer and provisional pairing and for the answer's decoded decision and Part, and the outcome's target Part, equalling the provisional row's.
  - Requirement (plan review round 4, finding 6): the guard covers agent-written outcomes too. An outcome row the agent writer inserts needs a provisional row in the transaction, and its lot, question, revision, decoded decision, target Part and modes agree with the provisional authority, the modes being those the decision permits; this task decides how the guard derives them and records it in `notes.md`.
  - The provisional card and Change in Processing › Match.

- Verification:
  - fast tests for each condition;
  - PG tests, run as the agent writer role that `grantAgentWriter` provisions, as production does: a provisional answer that rebinds the lot, settling it and applying its modes (add stock skipping Research) in one transaction that is asserted to commit, with its rows read back afterwards; the role refused a direct answer insert without a provisional row and a provisional row without an answer, both at commit, and a provisional row on an `operator_only` or closed question, or naming another Part, at insertion; the role's transaction with a valid provisional row and add-stock advice but an answer row saying New Part, or add stock to another Part, refused at commit with nothing left behind; an agent-writer outcome row with no provisional row (unpaired), and a paired outcome whose modes differ from those its decision permits, each refused at commit in `tests/functional/pg/processing/match-provisional.test.ts` (round 4, finding 6); an eligibility refusal committing advice only; refused for New Part; refused with uncoded stock `some` or `unknown`; refused for a lot with no batch code and for a batch-code lookup that failed in transport or couldn't be proved complete; accepted when the batch-code lookup completes with zero rows (plan review round 5, finding 4); refused with a level `unresolved` (a name-only maker; competing part numbers); each ordering in the design's transitions table; and Change rerunning work;
  - the operator's existing answer PG tests, unchanged, through `applyAnswers`;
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
  - `provisionalRefusals`, called only from `requireMatchValidations` after `pinnedValidationRefusal`, which stays unchanged (`review/match/match-gate.service.ts`).
  - The notice in `ManualWorkspace`.

- Verification: PG tests for preparation succeeding with unconfirmed answers, Confirm writing a row and the live notice clearing, approval refused naming every lot and then allowed without a new preparation, a stale Confirm refused, and Change leaving the list; frontend tests for the notice.

- [ ] 2.1 RED: the tests above.

- [ ] 2.2 GREEN: route, refusal, notice.

- [ ] 2.3 Refactor and run the checks.

## 3. Sequence test: advice, provisional answers, Change and Confirm

- PR delivery: PR-A.

- Outcome: BI-048's base generator (`bi-048-match-with-examine` task 4) extended with provisional answers, Confirm and Confirm all. A lead turn stays a sequence of separate tool calls (read the inbox, read the question with `read_match_question` or read evidence, `match_advice` with or without `answer: true`), and the generator injects Review events in each gap between them: edits, Undo, removal, Check again (new, equivalent and replacing), Change, operator answers, Confirm, and stale retries of an earlier call. It checks the design's state-table invariants, and `bi-048-match-with-examine`'s advice invariants, after every step. Task 1's and task 2's transaction-level scenario tests stay.

- Scope: `tests/functional/pg/processing/match-provisional-sequence.test.ts`, adding events and invariants to the shared generator in `tests/support/match-sequence.ts` without copying it.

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

- [ ] 5.2 Run `pnpm openspec:overlap --change bi-050-match-provisional-answers`.

- [ ] 5.3 Sync the delta specs.

- [ ] 5.4 Record open items in `notes.md`, archive and repair active links to the archive.

After the sync-and-archive pull request merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.
