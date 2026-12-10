# Implementation and delivery tasks

## Plan context

- Proposal: [proposal.md](proposal.md). Design: [design.md](design.md). Specs:
  - [processing-match](specs/processing-match/spec.md);
  - [ui-design-system](specs/ui-design-system/spec.md);
  - [processing-agent-sessions](specs/processing-agent-sessions/spec.md).
- Reuse recommendation: extend Match's own tables, outcome revision, inbox and tool server, with no new dependency (proposal, "Reuse and dependency assessment").
- Change name: `match-with-examine`. Index: BI-048.
- Before the first delivery PR, resolve PM-2 and PM-6 ([design, Risks and open decisions](design.md#risks-and-open-decisions)) with Mitch. The tasks are written to the recommendations.
- Prerequisites:
  - BI-022 (`agent-stage-inputs-outputs`) through PR-G2c, which gives the `/7` pipeline and Processing › Match. That includes PR-G2b's `matchOwningStage(lot, researchRan)`, `matchSettled` and `matchWork` in `processing/match/work.ts`, which are not yet in `main`.
  - BI-022's sync and archive before this change's sync: `processing-match` and the "Stage tool sets" requirement exist only as BI-022's deltas, and this change's modified blocks copy their text.
- Dependents: BI-050 (`match-provisional-answers`) and BI-051 (`match-something-else-follow-ups`) need PR-A merged.

## Completion and commit ordering

Complete and verify a checkbox action, then check it before committing the work it covers, staging `tasks.md` in the same commit. Review, publication, CI and merge actions stay unchecked until they happen.

## Task map and dependencies

| Task | Type | Prerequisites | Acceptance |
| --- | --- | --- | --- |
| 1. Advice contract, storage, tools `/2` and the `match_advice` tool | Behaviour | BI-022 PR-G2c | processing-match: "Examine advises…", "Advice is checked…", "Match questions are pinned"; processing-agent-sessions |
| 2. Examine told of its questions | Behaviour | 1 | processing-match: "Examine advises…" (told; Research-owned; `/1` lead), "Match questions are pinned" |
| 3. "Examine suggests" on the question | UI | 1 | processing-match: "The question shows Examine's advice"; ui-design-system: AI mark |
| 4. Live VM check of advice | Qualification | 1–3 | Proposal outcome |
| 5. Sync specs and archive | Docs | 1–4, BI-022 archived | All |

## PR delivery map

| Bundle | Outcome and included work | Tasks | Why this boundary | Prerequisites and order | Branch and subject | Gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-A Advice | Examine advises on its questions, and the question shows "Examine suggests" | 1, 2, 3 | Advice is the smallest user-visible outcome and needs the UI to be seen. It doesn't change what Match decides. It ships tools `/2`, which every later agent path needs. | BI-022 PR-G2c merged. Base `main`. Migration: advice table, question `operator_only` and the `match_question` inbox kind. | `feat/match-with-examine-advice`; `feat(match-with-examine): Examine advises on match questions` | `pnpm contracts:check`, intake fast tests, PG files for advice and for `/1` and `/2` admission through both adapters, the frontend checks, a demo recording. Independent review, CI green. |
| PR-E Live VM check | Advice on the agent VM | 4 | Needs advice merged | PR-A merged; Mitch's go-ahead for the VM run. | `test/match-with-examine-live`; `test(match-with-examine): check advice on the agent VM` | The run record on the PR. |
| PR-Z Sync and archive | Sync the delta specs and archive the change | 5 | Closes the change | All merged; BI-022 archived. | `docs/match-with-examine-archive`; `docs(match-with-examine): sync specs and archive` | Overlap check, strict validation, no unchecked box, review, CI green. |

PR-A takes the next free migration number when it is cut (`0069` is free today).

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
- Outcome: when a question opens on a lot Examine owns, by any path, a `/2` lead gets a `match_question` item and a finished lead wakes for it. Questions Research owns, and `/1` leads, get nothing (PM-2).
- Scope: `routeQuestion`, called by every caller of `openMatchQuestion` (`processing/match/settle.ts`, `identity-work.ts`, `commands.ts`), and later by `match-something-else-follow-ups`' reply reopen; `operator_only` written at insert; the `match_question` kind in `SessionInboxItem` and the inbox kind constraint, in task 1's migration; the item text that guides the lead.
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

## 4. Live VM check of advice

- PR delivery: PR-E.
- Outcome: one run on `bench-agent-m1-local`, after Mitch's go-ahead. Examine advises on a question it owns, and the question shows "Examine suggests".
- Verification: the run record attached to the PR.

- [ ] 4.1 Ask Mitch for the go-ahead.
- [ ] 4.2 Run, and attach the record.

## 5. Sync specs and archive

- PR delivery: PR-Z.

- [ ] 5.1 Reconcile `tasks.md`.
- [ ] 5.2 Run `pnpm openspec:overlap --change match-with-examine`.
- [ ] 5.3 Sync the delta specs.
- [ ] 5.4 Record open items in `notes.md`, archive and update the index links.
