# Implementation and delivery tasks

## Plan context

- Proposal: [proposal.md](proposal.md). Design: [design.md](design.md). Specs:
  - [processing-match](specs/processing-match/spec.md);
  - [approval-preparation](specs/approval-preparation/spec.md);
  - [header-workflow-status](specs/header-workflow-status/spec.md);
  - [ui-design-system](specs/ui-design-system/spec.md).
- Reuse recommendation: extend Match's own tables, answers, outcome revision, inbox and tool server, with no new dependency (proposal, "Reuse and dependency assessment").
- Change name: `match-with-examine`. Index: BI-041.
- Before each delivery PR, resolve PM-1 to PM-4 (proposal, "Open decisions for Mitch") with Mitch. The tasks are written to the recommendations.
- Prerequisites:
  - BI-022 (`agent-stage-inputs-outputs`) through PR-G2c, which gives the `/7` pipeline, Processing › Match and the `matchOwningStage` and `matchSettled` helpers.
  - BI-022's sync and archive before this change's sync: `processing-match` exists only as BI-022's delta.

## Completion and commit ordering

Complete and verify a checkbox action, then check it before committing the work it covers, staging `tasks.md` in the same commit. Review, publication, CI and merge actions stay unchecked until they happen.

## Task map and dependencies

| Task | Type | Prerequisites | Acceptance |
| --- | --- | --- | --- |
| 1. Advice contract, storage and the `match_advice` tool | Behaviour | BI-022 PR-G2c | processing-match: "Examine advises…" (refusals) |
| 2. Examine told of its questions | Behaviour | 1 | processing-match: "Examine advises…" (suggests; Research-owned) |
| 3. "Examine suggests" on the question | UI | 1 | processing-match: "Examine advises…"; ui-design-system: AI mark |
| 4. Provisional answers | Behaviour | 1, 2 | processing-match: "Provisional answers…"; header-workflow-status (provisional) |
| 5. Confirm before approval | Behaviour | 4 | approval-preparation: "Confirm Examine's answers…" |
| 6. Something else to the stage's agent | Behaviour | 1 | processing-match: "Something else…"; header-workflow-status (follow-up) |
| 7. Sequence test over advice, answers and follow-ups | Test | 4, 6 | State-table invariants in design |
| 8. Levels on the outcome and the stock question | Behaviour | 1 | processing-match: "Match settles every level…" |
| 9. Apply for levels under an existing Part, and stock add | Behaviour | 8 | processing-match: "Match settles every level…" (supplier Part created) |
| 10. Live VM check | Qualification | 1–9 | Proposal outcomes |
| 11. Sync specs and archive | Docs | 1–10, BI-022 archived | All |

## PR delivery map

| Bundle | Outcome and included work | Tasks | Why this boundary | Prerequisites and order | Branch and subject | Gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-A | Examine advises on its questions, and the question shows "Examine suggests" | 1, 2, 3 | Advice is the smallest user-visible outcome and needs the UI to be seen. It doesn't change what Match decides. | BI-022 PR-G2c merged. Base `main`. | `feat/match-with-examine-advice`; `feat(match-with-examine): Examine advises on match questions` | `pnpm contracts:check`, intake fast tests, PG files for advice, the frontend checks, a demo recording. Independent review, CI green. |
| PR-B | Provisional answers, confirmation before approval, and the sequence test | 4, 5, 7 | A provisional answer must never be approvable unconfirmed, so it ships with the gate. The sequence test needs both. | PR-A merged. Task 7's Something else events arrive with PR-C, which extends the generator. | `feat/match-with-examine-provisional`; `feat(match-with-examine): let Examine answer provisionally, confirmed before approval` | As PR-A, plus the sequence test's seed search and the approval PG files. |
| PR-C | Something else goes to the stage's agent | 6 | An inbox and wake change, reviewable alone | PR-A merged (independent of PR-B). | `feat/match-with-examine-something-else`; `feat(match-with-examine): send Something else to the stage's agent` | As PR-A, plus the wake PG files and task 7's generator extended. |
| PR-D | Match settles every level, and apply creates them | 8, 9 | Outcome levels and the effects that consume them must ship together, or a level would show as created but never be made. | PR-A merged; PM-3 decided. | `feat/match-with-examine-levels`; `feat(match-with-examine): settle the manufacturer Part, supplier Part and stock item` | As PR-A, plus the apply PG files against the fake InvenTree. |
| PR-E | Live VM check | 10 | Needs every behaviour merged | PR-B, PR-C, PR-D merged; Mitch's go-ahead for the VM run. | `test/match-with-examine-live`; `test(match-with-examine): check advice and follow-ups on the agent VM` | The run record on the PR. |
| PR-Z | Sync and archive | 11 | Closes the change | All merged; BI-022 archived. | `docs/match-with-examine-archive`; `docs(match-with-examine): sync specs and archive` | Overlap check, strict validation, no unchecked box. |

## 1. Advice contract, storage and the `match_advice` tool

- PR delivery: PR-A.
- Outcome: Examine can record advice on an open match question it owns, and the app refuses stale or invalid advice.
- Scope:
  - `contracts/src/match.ts`: `MatchAdvice`, carrying the option, reasons with a sign and evidence references.
  - The tool's input and result.
  - A migration for `processing_match_advice`.
  - `processing/match/advice.ts`, which records advice under the question's lock.
  - The tool in `agents/tools/server.ts`.
  - The manifest revision bump for `/7` sessions.
- Approach: follow the design's "Advice is a tool call the app checks". Generation and option checks reuse the answer path's.
- Verification: fast contract tests, and a PG test for advice recorded, replaced, and refused as stale, as the wrong option or as foreign evidence.

- [ ] 1.1 RED: contract and PG tests for advice and its refusals.
- [ ] 1.2 GREEN: contract, migration, record and tool.
- [ ] 1.3 Refactor and run the checks.

## 2. Examine told of its questions

- PR delivery: PR-A.
- Outcome: when a question opens on a lot Examine owns, Examine's lineage gets a `match_question` item and a finished lead wakes for it. Questions Research owns send nothing (PM-2).
- Scope: `tellQuestion` beside `tellOutcome` (`processing/match/settle.ts`), the inbox item contract, and the lead's prompt text for the item.
- Verification: PG tests covering a question opening for a finished lead (woken, one item per question), a Research-owned question (no item), and a replaced question (the item names it as replaced).

- [ ] 2.1 RED: PG tests above.
- [ ] 2.2 GREEN: `tellQuestion` and the item.
- [ ] 2.3 Refactor and run the checks.

## 3. "Examine suggests" on the question

- PR delivery: PR-A.
- Outcome: Processing › Match, the question drawer and Needs you mark the suggested option, with Examine's reasons and compared photos, in the look approved on 2026-12-10. The design system's AI-mark rule widens to cover it.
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

## 4. Provisional answers

- PR delivery: PR-B.
- Outcome: Examine's advice with `answer: true` becomes a provisional decision when the app's checks agree. Research and Images run on it, and Change reruns them.
- Scope:
  - The provisional conditions (a)–(c) in `processing/match/answers.ts`.
  - `provisional` on the answer, with its migration.
  - The provisional card and Change in Processing › Match.
  - `matchWork` counting a provisional answer as settled, through `matchSettled`, unchanged.
- Verification:
  - fast tests for each condition;
  - PG tests for settle and start, refused when checks disagree, refused after the operator answers, and Change rerunning work;
  - frontend tests for the card.

- [ ] 4.1 RED: the tests above.
- [ ] 4.2 GREEN: conditions, record, card.
- [ ] 4.3 Refactor and run the checks.

## 5. Confirm before approval

- PR delivery: PR-B.
- Outcome: Review › Ready lists provisional answers with Change, Confirm and Confirm all, and approval refuses `match_provisional_unconfirmed` until each is confirmed.
- Scope:
  - `confirmed_at` and `confirmed_by`.
  - The confirm route.
  - The refusal in `pinnedValidationRefusal`.
  - The notice in `ManualWorkspace`.
- Verification: PG tests for approval refused and then allowed, and Change leaving the list; frontend tests for the notice.

- [ ] 5.1 RED: the tests above.
- [ ] 5.2 GREEN: route, refusal, notice.
- [ ] 5.3 Refactor and run the checks.

## 6. Something else to the stage's agent

- PR delivery: PR-C.
- Outcome: Something else reaches the owning agent, and the lot waits on its follow-up. Each of the three follow-ups, and Check again, ends the wait. The popover and Processing › Match say whose follow-up the lot waits for.
- Scope:
  - The `match_reply` inbox item to `matchOwningStage(lot)`'s lineage.
  - `follow_up` on the lot, with its migration.
  - The reply path of `match_advice`, which reopens the question with the reply (PM-1).
  - `matchWork` and the popover's "held for Examine's follow-up" reason.
- Verification:
  - PG tests for each follow-up outcome, a finished lead woken, Research-owned routing and Check again;
  - a `match-work` fast test;
  - popover and Match frontend tests.

- [ ] 6.1 RED: the tests above.
- [ ] 6.2 GREEN: routing, follow-up state, reply reopen, wording.
- [ ] 6.3 Refactor and run the checks.

## 7. Sequence test over advice, answers and follow-ups

- PR delivery: PR-B. PR-C extends the generator with Something else and replies.
- Outcome: a seeded random sequence test covering search settle, advise, provisional answer, operator answer, Change, Confirm, Something else, agent reply and Check again. It checks the design's state-table invariants after every step and injects Review events between the advice tool's read and its write.
- Verification: the test and a seed search of at least 500 seeds. It prints the seed and the sequence when it fails.

- [ ] 7.1 Write the generator and invariants for PR-B's events.
- [ ] 7.2 Run the seed search, fixing or recording each failure as a regression.

## 8. Levels on the outcome and the stock question

- PR delivery: PR-D.
- Outcome: outcomes name the manufacturer Part, the supplier Part and the stock item. A Part with stock and no deciding code gets the stock question, which Examine may advise on but never answer.
- Scope:
  - `MatchOutcome.levels` from `partGaps` and the batch-stock reads.
  - The `stock` question kind and its options (`more_stock_N` per PM-3).
  - Decision modes for each option.
  - Processing › Match showing the levels.
- Verification:
  - `match-rules` fast tests;
  - PG tests for levels on clear and decided outcomes and the stock question's options;
  - frontend tests.

- [ ] 8.1 RED: the tests above.
- [ ] 8.2 GREEN: levels, question kind, modes, view.
- [ ] 8.3 Refactor and run the checks.

## 9. Apply for levels under an existing Part, and stock add

- PR delivery: PR-D.
- Outcome: preparation plans and apply creates a missing manufacturer or supplier Part under an existing Part, and links the new stock item to it. With PM-3, more of the same stock adds the lot's quantity to the existing stock item, with a tracking note.
- Scope: `review/preparation-tree.ts`, `review/effects-plan.ts`, `execution/effects/*`, the fake InvenTree's endpoints and the effect results.
- Verification: PG apply tests against the fake InvenTree, and receipt tests.

- [ ] 9.1 RED: preparation and apply tests.
- [ ] 9.2 GREEN: effects.
- [ ] 9.3 Refactor and run the checks.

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
