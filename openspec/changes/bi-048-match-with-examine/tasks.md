# Implementation and delivery tasks

## Plan context

- Proposal: [proposal.md](proposal.md). Design: [design.md](design.md). Specs:
  - [processing-match](specs/processing-match/spec.md);
  - [ui-design-system](specs/ui-design-system/spec.md);
  - [processing-agent-sessions](specs/processing-agent-sessions/spec.md).
- Reuse recommendation: extend Match's own tables, outcome revision, inbox and tool server, with no new dependency (proposal, "Reuse and dependency assessment").
- Change name: `bi-048-match-with-examine`. Legacy ID: BI-048.
- Before the first delivery PR, resolve PM-2 and PM-6 ([design, Risks and open decisions](design.md#risks-and-open-decisions)) with Mitch. The tasks are written to the recommendations.
- Prerequisites:
  - BI-022 (`bi-022-agent-stage-inputs-outputs`) through PR-G2c, which activates the `/7` pipeline and Processing › Match. PR-G2b's `matchOwningStage(lot, researchOwned)`, `researchOwnedLots`, `matchSettled` and `matchWork` are already in `main` (`processing/match/work.ts`).
  - BI-022's sync and archive before this change's sync: `processing-match` and the "Stage tool sets" requirement exist only as BI-022's deltas, and this change's modified blocks copy their text.
- Dependents: BI-050 (`bi-050-match-provisional-answers`) and BI-051 (`bi-051-match-something-else-follow-ups`) need PR-A merged; their sequence tests extend task 4's generator.

## Completion and commit ordering

Complete and verify a checkbox action, then check it before committing the work it covers, staging `tasks.md` in the same commit. Review, publication, CI and merge actions stay unchecked until they happen.

## Task map and dependencies

| Task                                                                | Type          | Prerequisites        | Acceptance                                                                                                                                                                                            |
| ------------------------------------------------------------------- | ------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Advice contract, storage, tools `/2` and the `match_advice` tool | Behaviour     | BI-022 PR-G2c        | processing-match: "Examine advises…", "Advice is checked…", "Match questions are pinned"; processing-agent-sessions                                                                                   |
| 2. Examine told of its questions                                    | Behaviour     | 1                    | processing-match: "Examine advises…" (told; Research-owned; `/1` lead), "A question is told to a lead only when it opens", "The lead reads the question it was told of", "Match questions are pinned" |
| 3. "Examine suggests" on the question                               | UI            | 1                    | processing-match: "The question shows Examine's advice"; ui-design-system: AI mark                                                                                                                    |
| 4. Sequence test: advice                                            | Test          | 1, 2                 | State-table invariants and "When advice shows" in design                                                                                                                                              |
| 5. Live VM check of advice                                          | Qualification | 1–4                  | Proposal outcome                                                                                                                                                                                      |
| 6. Sync specs and archive                                           | Docs          | 1–5, BI-022 archived | All                                                                                                                                                                                                   |

## PR delivery map

| Bundle                | Outcome and included work                                                                                                                                                 | Tasks      | Why this boundary                                                                                                                                                       | Prerequisites and order                                                                                                   | Branch and subject                                                                                             | Gates                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR-A Advice           | Examine advises on its questions, the question shows "Examine suggests", and the base sequence test covers it                                                             | 1, 2, 3, 4 | Advice is the smallest user-visible outcome and needs the UI to be seen. It doesn't change what Match decides. It ships tools `/2`, which every later agent path needs. | BI-022 PR-G2c merged. Base `main`. Migration: advice table, question `operator_only` and the `match_question` inbox kind. | `feat/bi-048-match-with-examine-advice`; `feat(bi-048-match-with-examine): Examine advises on match questions` | `pnpm contracts:check`; `pnpm test:intake` (fast, including the new contract tests and `src/agents/session/session-admission.test.ts`, `src/agents/session/claude-session-admission.functional.test.ts` and `src/processing/stage-policy.service.test.ts` for `/1` and `/2`); the PG files `src/processing/match/settle.service.integration.test.ts`, `tests/functional/pg/processing/match-advice.test.ts` (new: advice, `read_match_question`, the maximum-size item), `src/inbox/inbox.functional.test.ts`, `src/processing/currentness.service.revisions.integration.test.ts` (wake), `src/processing/stage-policy.service.integration.test.ts` and `tests/functional/pg/processing/match-advice-sequence.test.ts` (task 4, with its 500-seed search), each run alone with `pnpm --filter @invimport/intake-server exec tsx --test --test-global-setup=tests/support/global-setup.ts <file>` (the full tier runs in CI); `pnpm typecheck`, `pnpm lint:frontend`, `pnpm test:frontend`, `pnpm build`; a demo recording. Independent review, CI green. |
| PR-E Live VM check    | Advice on the agent VM                                                                                                                                                    | 5          | Needs advice merged                                                                                                                                                     | PR-A merged; Mitch's go-ahead for the VM run.                                                                             | `test/bi-048-match-with-examine-live`; `test(bi-048-match-with-examine): check advice on the agent VM`         | The run record on the PR.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| PR-Z Sync and archive | Sync the delta specs and archive the change. After this pull request merges into `main`, remove its worktrees and local branches. The change is fully archived only then. | 6          | Closes the change                                                                                                                                                       | All merged; BI-022 archived.                                                                                              | `docs/bi-048-match-with-examine-archive`; `docs(bi-048-match-with-examine): sync specs and archive`            | Overlap check, strict validation, no unchecked box, after this pull request merges into `main`, its worktrees and local branches are removed and the change is fully archived, review, CI green.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

PR-A takes the next free migration number when it is cut (`0069` is free today).

## 1. Advice contract, storage, tools `/2` and the `match_advice` tool

- PR delivery: PR-A.

- Outcome: Examine can record advice on an open match question it owns, and the app refuses stale or invalid advice. Leads sealed with tools `/1` keep working without it.

- Scope:
  - `contracts/src/match.ts`: `MatchAdvice`, with the option, reasons with a sign, and `lot_evidence` or `candidate_fact` references.
  - The tool's input and result, and `native-session-stage-tools/2` in `contracts/src/stage-input.ts`.
  - The `/7` manifest decoder accepting a sealed `/1` or `/2`; `expectedToolProfile` (`processing/stage-policy.ts`) and the claim guard `sealedToolProfile` (`agents/session/turn/turn-claim.service.ts`) accepting either; new `/7` inputs sealing `/2` (`processing/session-input.ts`).
  - `stageToolSet(manifest)`, read by both `sessionToolNames` (`agents/session/session-runner.ts`) and the tool server's offering (`agents/tools/server.ts`), adding `match_advice` and `read_match_question` for a `/2` Examine lead.
  - `read_match_question` (design, "The full facts come from an authorised read"): read-only, for the current `/2` Examine lead and a question whose `match_question` item went to its lineage, returning the stored question bytes as validated `MatchQuestion` content in pages, each within a named bound under `BRIEF_ENTRY_MAX_BYTES`.
  - Requirement (plan review round 4, finding 1): every section (title and reason, steps, keys, notes, candidates) is paged by serialised byte size, and no section is assumed to fit one page; this task decides how items split, including an item larger than the bound alone, and records it in `notes.md`. Test: `read_match_question` regression in `tests/functional/pg/processing/match-advice.test.ts` with every section at its contract maximum at once, each page measured under the bound and the pages reassembling to the stored bytes.
  - A migration for `processing_match_advice` and `processing_match_question.operator_only`.
  - `questionAnswerableNow`, extracted from `requireAnswerable` in `processing/match/answers.ts` and used by both.
  - `processing/match/advice.ts`, which runs as a write tool (Capture, then job, attempt and session, then the lot's Match lock), validates lineage, ownership, the inbox item, the pins `(question_id, outcome_revision, identity_revision)` and the evidence, then records advice.
  - The Match read's "When advice shows" rule, calling `questionAnswerableNow`, the predicate the write path calls.

- Approach: follow the design's "Advice is a tool call the app checks" and "Rollout needs a second stage tool profile".

- Verification:
  - fast contract tests;
  - PG tests for advice recorded and replaced; refused and hidden while a search is pending; shown again and accepted after an equivalent search keeps the question; refused and never shown after a replacing search; hidden and refused after a search settles `unavailable` with the question still open; hidden and refused after a Review rebind of the lot with the drift sweep held back; refused from a foreign or superseded lineage, on a Research-owned lot, for the wrong option, and for evidence outside the lot or the question bytes; `read_match_question` returning every page of a question to its lead and refused for a foreign or superseded lineage, a `/1` lead and a question told to another lineage;
  - a PG test with a `/1` lead and a `/2` lead in two `/7` batches that runs native admission through the Claude and Codex adapters, and a Start fresh lead resealed as `/2`.

- [ ] 1.1 RED: contract and PG tests above.

- [ ] 1.2 GREEN: contract, tools `/2`, migration, `questionAnswerableNow`, record and tool.

- [ ] 1.3 Refactor and run the checks.

## 2. Examine told of its questions

- PR delivery: PR-A.

- Outcome: when a question opens on a lot Examine owns, by any path, a `/2` lead gets a `match_question` item and a finished lead wakes for it. Questions Research owns, `/1` leads, and questions that opened with no eligible lead get nothing, even after a later lead is sealed with `/2` (PM-2).

- Scope: `routeQuestion`, called by every caller of `openMatchQuestion` (`processing/match/settle.ts`, `identity-work.ts`, `commands.ts`), and later by `bi-051-match-something-else-follow-ups`' reply reopen; `operator_only` written at insert; the `match_question` kind in `SessionInboxItem` and the inbox kind constraint, in task 1's migration; the item as a bounded notice (question ID, pins, `operator_only`, option IDs, candidate pks and clipped names) within `MAX_MATCH_QUESTION_ITEM_BYTES`; the item text that guides the lead to `read_match_question`.

- Verification: PG tests covering a question opening for a finished lead (woken, one item per question), an amendment's question, a Change question (item marked operator-only), an equivalent search (no new item; the old one still valid), a Research-owned question (no item), a `/1` lead (no item), a question opened under a `/1` lead that stays without an item after Start fresh reseals the lead as `/2`, a replaced question (the item names it as replaced), and a maximum-size valid question (five candidates, every array and label at its contract maximum, in characters that escape to six bytes) whose item goes through the real `agent_session_inbox` insert and whose settlement commits; a fast test that the item builder's worst case is within `MAX_MATCH_QUESTION_ITEM_BYTES` and that bound within the inbox limit.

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

## 4. Sequence test: advice

- PR delivery: PR-A.

- Outcome: a seeded randomised sequence test, the base generator that BI-050 and BI-051 extend. A lead turn is a sequence of separate tool calls: read the inbox, read the question with `read_match_question`, read the batch or fetch evidence, then `match_advice`. The generator injects Review events in every gap between two of those calls, as well as between turns: lot edits that change identity, Undo, lot removal, Check again settling new, equivalent or replacing, Change, operator answers, and stale retries of an earlier `match_advice` with its old pins. It also injects a search settling `unavailable` and a Review rebind with the drift sweep held back. It checks the design's invariants after every step (see the design's verification strategy). Tasks 1 and 2 keep their transaction-level scenario tests.

- Scope: the generator, its event set and invariants in `tests/support/match-sequence.ts`, run by `tests/functional/pg/processing/match-advice-sequence.test.ts`, built so later changes add events and invariants without copying it. Fixture replies stay within the `@invimport/contracts` limits and pin evidence and version IDs, and the simulated Review events cite the `intake-server/src` code they follow.

- Verification: a seed search of at least 500 seeds. It prints the seed and the sequence when it fails, and each failure found becomes a hand-written regression.

- [ ] 4.1 Write the generator, events and invariants.

- [ ] 4.2 Run the seed search, fixing or recording each failure as a regression.

## 5. Live VM check of advice

- PR delivery: PR-E.

- Outcome: one run on `bench-agent-m1-local`, after Mitch's go-ahead. Examine advises on a question it owns, and the question shows "Examine suggests".

- Verification: the run record attached to the PR.

- [ ] 5.1 Ask Mitch for the go-ahead.

- [ ] 5.2 Run, and attach the record.

## 6. Sync specs and archive

- PR delivery: PR-Z.

- [ ] 6.1 Reconcile `tasks.md`.

- [ ] 6.2 Run `pnpm openspec:overlap --change bi-048-match-with-examine`.

- [ ] 6.3 Sync the delta specs.

- [ ] 6.4 Record open items in `notes.md`, archive and repair active links to the archive.

After the sync-and-archive pull request merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.
