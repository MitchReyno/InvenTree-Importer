# Implementation and delivery tasks

## Plan context

- Proposal: [proposal.md](proposal.md). Design: [design.md](design.md). Specs:
  - [processing-match](specs/processing-match/spec.md);
  - [approval-preparation](specs/approval-preparation/spec.md);
  - [header-workflow-status](specs/header-workflow-status/spec.md);
  - [ui-design-system](specs/ui-design-system/spec.md);
  - [processing-agent-sessions](specs/processing-agent-sessions/spec.md).
- Reuse recommendation: extend Match's own tables, answer path, outcome revision, inbox and tool server, with no new dependency (proposal, "Reuse and dependency assessment").
- Change name: `match-with-examine`. Index: BI-041.
- Before the first delivery PR, resolve PM-1 to PM-8 ([design, Risks and open decisions](design.md#risks-and-open-decisions)) with Mitch. The tasks are written to the recommendations.
- Prerequisites:
  - BI-022 (`agent-stage-inputs-outputs`) through PR-G2c, which gives the `/7` pipeline and Processing › Match. That includes PR-G2b's `matchOwningStage(lot, researchRan)`, `matchSettled` and `matchWork` in `processing/match/work.ts`, which are not yet in `main`.
  - BI-022's sync and archive before this change's sync: `processing-match` and the "Stage tool sets" requirement exist only as BI-022's deltas, and this change's modified blocks copy their text.

## Completion and commit ordering

Complete and verify a checkbox action, then check it before committing the work it covers, staging `tasks.md` in the same commit. Review, publication, CI and merge actions stay unchecked until they happen.

## Task map and dependencies

| Task | Type | Prerequisites | Acceptance |
| --- | --- | --- | --- |
| 1. Advice contract, storage, tools `/2` and the `match_advice` tool | Behaviour | BI-022 PR-G2c | processing-match: "Examine advises…", "Match questions are pinned"; processing-agent-sessions |
| 2. Examine told of its questions | Behaviour | 1 | processing-match: "Examine advises…" (told; Research-owned; Change), "Match questions are pinned" |
| 3. "Examine suggests" on the question | UI | 1 | processing-match: "The match question"; ui-design-system: AI mark |
| 8. Level reads on the outcome and stock without a code | Behaviour | BI-022 PR-G2c | processing-match: "The match question", "Match settles the manufacturer and supplier Part" |
| 9. Validation and apply for levels under an existing Part | Behaviour | 8 | processing-match: "Validation compares the resolved target", "Fillable gaps", "Match settles the manufacturer and supplier Part", "Lots that disagree on a shared create are blocked" |
| 4. Provisional answers | Behaviour | 1, 2, 8 | processing-match: "Provisional answers…", "Decisions set stage modes"; header-workflow-status (provisional) |
| 5. Confirm before approval | Behaviour | 4 | approval-preparation: "Confirm Examine's answers…"; processing-match: "Approval checks the lot's Match state" |
| 7. Sequence test: advice, provisional answers, Change and Confirm | Test | 4, 5 | State-table invariants in design |
| 6. Something else to the Examine lead | Behaviour | 1, 4 | processing-match: "Something else…", "When a follow-up ends"; header-workflow-status (follow-up) |
| 7b. Sequence test: follow-ups | Test | 6, 7 | State-table invariants in design |
| 10. Live VM check | Qualification | 1–9, 7b | Proposal outcomes |
| 11. Sync specs and archive | Docs | 1–10, 7b, BI-022 archived | All |

## PR delivery map

| Bundle | Outcome and included work | Tasks | Why this boundary | Prerequisites and order | Branch and subject | Gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-A Advice | Examine advises on its questions, and the question shows "Examine suggests" | 1, 2, 3 | Advice is the smallest user-visible outcome and needs the UI to be seen. It doesn't change what Match decides. It ships tools `/2`, which every later agent path needs. | BI-022 PR-G2c merged. Base `main`. Migration: advice table, question `operator_only` and the `match_question` inbox kind. | `feat/match-with-examine-advice`; `feat(match-with-examine): Examine advises on match questions` | `pnpm contracts:check`, intake fast tests, PG files for advice and for `/1` and `/2` admission through both adapters, the frontend checks, a demo recording. Independent review, CI green. |
| PR-B Levels | Match settles the manufacturer and supplier Part, and apply creates them under an existing Part | 8, 9 | Outcome levels and the effects that consume them must ship together, or a level would show as created but never be made. | BI-022 PR-G2c merged; independent of PR-A. Migration: none unless the outcome contract moves to `/2`; the effects plan moves to `/4`. | `feat/match-with-examine-levels`; `feat(match-with-examine): settle the manufacturer and supplier Part` | As PR-A, plus the retained-plan contract tests and the apply PG files against the fake InvenTree. |
| PR-C Provisional | Provisional answers, confirmation before approval, and their sequence test | 4, 5, 7 | A provisional answer must never be approvable unconfirmed, so it ships with the gate. Its limits read PR-B's level facts. | PR-A and PR-B merged. Migration: the immutable provisional and confirmation tables. | `feat/match-with-examine-provisional`; `feat(match-with-examine): let Examine answer provisionally, confirmed before approval` | As PR-A, plus the approval PG files and task 7's seed search. |
| PR-D Follow-up | Something else on an Examine-owned question goes to the lead, and the sequence test covers it | 6, 7b | An inbox and follow-up change, reviewable alone. Its reply reopens an operator-only question from PR-C, and 7b extends PR-C's generator. | PR-A and PR-C merged. Migration: follow-up table, `follow_up_id` and the `match_follow_up` inbox kind. | `feat/match-with-examine-follow-up`; `feat(match-with-examine): send Something else to Examine` | As PR-A, plus the wake PG files and task 7b's seed search. |
| PR-E Live VM check | Advice, a provisional answer and a follow-up on the agent VM | 10 | Needs every behaviour merged | PR-A to PR-D merged; Mitch's go-ahead for the VM run. | `test/match-with-examine-live`; `test(match-with-examine): check advice and follow-ups on the agent VM` | The run record on the PR. |
| PR-Z Sync and archive | Sync the delta specs and archive the change | 11 | Closes the change | All merged; BI-022 archived. | `docs/match-with-examine-archive`; `docs(match-with-examine): sync specs and archive` | Overlap check, strict validation, no unchecked box, review, CI green. |

Each PR that adds a migration takes the next free number when it is cut (`0069` is free today).

## 1. Advice contract, storage, tools `/2` and the `match_advice` tool

- PR delivery: PR-A.
- Outcome: Examine can record advice on an open match question it owns, and the app refuses stale or invalid advice. Leads sealed with tools `/1` keep working without it.
- Scope:
  - `contracts/src/match.ts`: `MatchAdvice`, with the option, reasons with a sign, and `lot_evidence` or `candidate_fact` references.
  - The tool's input and result, and `native-session-stage-tools/2` in `contracts/src/stage-input.ts`.
  - The `/7` manifest decoder accepting a sealed `/1` or `/2`; `expectedToolProfile` (`processing/stage-policy.ts`) and the claim guard `sealedToolProfile` (`agents/session/session-runner.ts`) accepting either; new `/7` inputs sealing `/2` (`processing/session-input.ts`).
  - `stageToolSet(manifest)`, read by both `sessionToolNames` (`agents/session/session-runner.ts`) and the tool server's offering (`agents/tools/server.ts`), adding `match_advice` for a `/2` Examine lead.
  - A migration for `processing_match_advice` and `processing_match_question.operator_only`.
  - `questionAnswerableNow`, extracted from `requireAnswerable` in `processing/match/answers.ts` and used by both.
  - `processing/match/advice.ts`, which runs as a write tool (Capture, then job, attempt and session, then the lot's Match lock), validates lineage, ownership, the inbox item, the pins `(question_id, outcome_revision, identity_revision)` and the evidence, then records advice.
  - The Match read's "When advice shows" rule.
- Approach: follow the design's "Advice is a tool call the app checks" and "Rollout needs a second stage tool profile".
- Verification:
  - fast contract tests;
  - PG tests for advice recorded and replaced; refused and hidden while a search is pending; shown again and accepted after an equivalent search keeps the question; refused and never shown after a replacing search; refused from a foreign or superseded lineage, on a Research-owned lot, for the wrong option, and for evidence outside the lot or the question bytes;
  - a PG test with a `/1` lead and a `/2` lead in two `/7` batches that runs native admission through the Claude and Codex adapters, and a Start fresh lead resealed as `/2`.

- [ ] 1.1 RED: contract and PG tests above.
- [ ] 1.2 GREEN: contract, tools `/2`, migration, `questionAnswerableNow`, record and tool.
- [ ] 1.3 Refactor and run the checks.

## 2. Examine told of its questions

- PR delivery: PR-A.
- Outcome: when a question opens on a lot Examine owns, by any path, a `/2` lead gets a `match_question` item and a finished lead wakes for it. Questions Research owns, and `/1` leads, get nothing (PM-2, PM-4).
- Scope: `routeQuestion`, called by every caller of `openMatchQuestion` (`processing/match/settle.ts`, `identity-work.ts`, `commands.ts`) and later by the reply reopen; `operator_only` written at insert; the `match_question` kind in `SessionInboxItem` and the inbox kind constraint, in task 1's migration; the item text that guides the lead.
- Verification: PG tests covering a question opening for a finished lead (woken, one item per question), an amendment's question, a Change question (item marked operator-only), an equivalent search (no new item; the old one still valid), a Research-owned question (no item), a `/1` lead (no item) and a replaced question (the item names it as replaced).

- [ ] 2.1 RED: PG tests above.
- [ ] 2.2 GREEN: `routeQuestion`, `operator_only` and the item.
- [ ] 2.3 Refactor and run the checks.

## 3. "Examine suggests" on the question

- PR delivery: PR-A.
- Outcome: Processing › Match, the question drawer and Needs you mark the suggested option with Examine's reasons and the codes it compared, in the look approved on 2026-12-10 without the compared photos (PM-6). The design system's AI-mark rule widens to cover it.
- Scope:
  - The option component in `components/processing` and the question step.
  - Tokens for the band, its finer-dot dither and the gradient divider.
  - `DESIGN.md` and the ui-design-system rule.
- Approach: build from the final look recorded in the design log's "Decision … approved as final" entry.
- Verification:
  - component tests for the option unselected and selected, and the reasons list;
  - contrast checks;
  - a demo recording on the PR.

- [ ] 3.1 RED: component tests.
- [ ] 3.2 GREEN: the option, reasons and tokens.
- [ ] 3.3 Run the frontend checks and record the demo.

## 8. Level reads on the outcome and stock without a code

- PR delivery: PR-B.
- Outcome: each Part candidate's manufacturer and supplier Part are read completely, and a candidate-backed decision's outcome names each as existing, to be created, not applicable or ambiguous. Candidates carry an uncoded stock fact and show a sample. Clear outcomes, operator-chosen Parts and New Part record no levels (PM-8).
- Scope:
  - Exact `list_manufacturer_parts {part, mpn}` and `list_supplier_parts {part, supplier, sku}` reads through `everyRow` in `processing/match/search.ts`, with the five facts in the design's table.
  - A `list_stock {part}` read through `everyRow` giving `none`, `some` (digest, sample and count) or `unknown`.
  - Level facts and the uncoded stock fact in `coveredOf` and `questionCoveredOf`, so `nextStep` asks again when they change.
  - `MatchOutcome.levels`, as an optional field or under outcome contract `/2` if strict decoding refuses one.
  - Processing › Match and the question showing the levels and the stock.
- Verification:
  - `match-rules` fast tests for each level fact, the uncoded stock fact and the fingerprint;
  - PG tests for levels on a candidate-backed decision and none on clear or chosen-Part outcomes; an unknown level making the search unavailable; uncoded stock after the first page making the fact `unknown`; a changed level asking the question again;
  - frontend tests.

- [ ] 8.1 RED: the tests above.
- [ ] 8.2 GREEN: reads, facts, fingerprint, levels, view.
- [ ] 8.3 Refactor and run the checks.

## 9. Validation and apply for levels under an existing Part

- PR delivery: PR-B.
- Outcome: pass 3 re-reads the levels and the uncoded stock fact and blocks on `level_changed`, `level_unknown`, `level_ambiguous` and `uncoded_stock_changed`. Preparation writes a `bench-effects-plan/4` with typed level bindings, shows the levels, and blocks `level_conflict`. Apply creates a missing manufacturer or supplier Part under an existing Part and links the new stock item to the supplier Part, with preconditions, receipts and recovery by key.
- Scope:
  - Level findings in `processing/match/validation.ts`.
  - `review/preparation-tree.ts` and the plan builder: the `/4` bindings, shared create keys and `level_conflict`.
  - `execution/effects/effects-plan.ts`: the `/4` decoder, with `/1`–`/3` unchanged.
  - `execution/effects/*`: preconditions, dispatch waiting on `{create: key}`, the supplier and stock bodies, receipts.
  - `execution/effects/effects-sent-body.ts`: recovery checks of `manufacturer_part` and `supplier_part` against the resolved references.
  - The fake InvenTree's endpoints and the effect results.
- Verification: retained-plan contract tests (`/4` round trip, `/1`–`/3` still decoding, a reference to a missing create refused); PG apply tests against the fake InvenTree for two lots sharing one supplier create, a `level_conflict`, an `existing` reference gone before dispatch, and a lost create response recovered; receipt tests.

- [ ] 9.1 RED: validation, preparation and apply tests.
- [ ] 9.2 GREEN: findings, the `/4` plan and effects.
- [ ] 9.3 Refactor and run the checks.

## 4. Provisional answers

- PR delivery: PR-C.
- Outcome: Examine's advice with `answer: true` becomes a provisional decision when conditions (a)–(c) hold. The decision's stage modes apply at once, and Change reruns the work.
- Scope:
  - The provisional conditions in `processing/match/answers.ts`, reading task 8's level and uncoded stock facts. New Part is advisory only (PM-7).
  - The answer core: `applyAnswers` with its locking moved to its callers, so `match_advice` calls it inside its own write-tool transaction after re-running every check.
  - The immutable `processing_match_provisional` table, with its migration.
  - The provisional card and Change in Processing › Match.
- Verification:
  - fast tests for each condition;
  - PG tests for settle and its modes (add stock skipping Research) in one transaction, an eligibility refusal committing advice only, refused for New Part, refused with uncoded stock `some` or `unknown`, each ordering in the design's transitions table, an operator-only question refused, and Change rerunning work;
  - frontend tests for the card and for a stale operator answer keeping the selection.

- [ ] 4.1 RED: the tests above.
- [ ] 4.2 GREEN: conditions, record, card.
- [ ] 4.3 Refactor and run the checks.

## 5. Confirm before approval

- PR delivery: PR-C.
- Outcome: Review › Ready shows a live, non-blocking notice listing unconfirmed provisional answers, with Change, Confirm and Confirm all. Approval refuses `match_provisional_unconfirmed`, naming every unconfirmed lot.
- Scope:
  - The immutable `processing_match_confirmation` table, in task 4's migration, with the authenticated operator's ID.
  - The confirm route (Capture, then Match locks in lot-ID order), its pins and `match_provisional_changed`.
  - `provisionalRefusals`, called only from `requireMatchValidations` after `pinnedValidationRefusal`, which stays unchanged (`review/match-gate.ts`).
  - The notice in `ManualWorkspace`.
- Verification: PG tests for preparation succeeding with unconfirmed answers, Confirm writing a row and the live notice clearing, approval refused naming every lot and then allowed without a new preparation, a stale Confirm refused, and Change leaving the list; frontend tests for the notice.

- [ ] 5.1 RED: the tests above.
- [ ] 5.2 GREEN: route, refusal, notice.
- [ ] 5.3 Refactor and run the checks.

## 7. Sequence test: advice, provisional answers, Change and Confirm

- PR delivery: PR-C.
- Outcome: a seeded random sequence test over search settle (new, equivalent and replacing), advise, provisional answer, operator answer, Change, Confirm and Confirm all. It checks the design's state-table invariants after every step and injects Review events between the advice tool's read and its write.
- Verification: the test and a seed search of at least 500 seeds. It prints the seed and the sequence when it fails.

- [ ] 7.1 Write the generator and invariants.
- [ ] 7.2 Run the seed search, fixing or recording each failure as a regression.

## 6. Something else to the Examine lead

- PR delivery: PR-D.
- Outcome: Something else on an Examine-owned question reaches an eligible lead, and the lot waits on its follow-up. A correction, a reply or Check again ends the wait; asking keeps the lot held. Research-owned Something else, and lots with no eligible lead, are held as today (PM-5). The popover and Processing › Match say the lot waits for Examine's follow-up.
- Scope:
  - `processing_match_follow_up` and `processing_match.follow_up_id`, with their migration, and the `match_follow_up` inbox kind.
  - Creating the follow-up in `settleAnswer`'s held branch, and ending it in `requestSearch`, `reopenMatch`, split, retirement and the lineage's supersession.
  - The follow-up context check, in the write-tool lock order, shared by the reply and `ask`.
  - The reply path of `match_advice`, which reopens an operator-only question with the reply (PM-1) through `routeQuestion`.
  - An optional `follow_up_id` on `ask` for `/2` sessions, recording `asked_question_id` for the question asked or returned.
  - `matchWork`'s follow-up count and the popover's "held for Examine's follow-up" reason.
  - The header-workflow-status delta turned into a modified block of "Stage rows in workflow details", copied from BI-022 PR-G2b's merged text.
- Verification:
  - PG tests for each follow-up outcome, a finished lead woken, a late reply refused after a second Something else, Check again landing between delivery and each of reply, ask and a correction, Change on a held lot ending the follow-up, a late answer to a linked ask reaching the lineage without touching Match, a Research-owned question held as today, and a `/1` lead held as today;
  - a `match-work` fast test;
  - popover and Match frontend tests.

- [ ] 6.1 RED: the tests above.
- [ ] 6.2 GREEN: follow-up state, routing, reply reopen, wording.
- [ ] 6.3 Refactor and run the checks.

## 7b. Sequence test: follow-ups

- PR delivery: PR-D.
- Outcome: task 7's generator extended with Something else, follow-up, reply, ask, Check again, Change on a held lot and split, with the same invariants and the same injection of Review events between the advice tool's read and its write.
- Verification: a seed search of at least 500 seeds. It prints the seed and the sequence when it fails.

- [ ] 7b.1 Extend the generator and invariants.
- [ ] 7b.2 Run the seed search, fixing or recording each failure as a regression.

## 10. Live VM check

- PR delivery: PR-E.
- Outcome: one run on `bench-agent-m1-local`, after Mitch's go-ahead. Examine advises on a question and answers one provisionally, the operator confirms it, and a Something else follow-up reopens or corrects a lot.
- Verification: the run record attached to the PR.

- [ ] 10.1 Ask Mitch for the go-ahead.
- [ ] 10.2 Run, and attach the record.

## 11. Sync specs and archive

- PR delivery: PR-Z.

- [ ] 11.1 Reconcile `tasks.md`.
- [ ] 11.2 Run `pnpm openspec:overlap --change match-with-examine`.
- [ ] 11.3 Sync the delta specs.
- [ ] 11.4 Record open items in `notes.md`, archive and update the index links.
