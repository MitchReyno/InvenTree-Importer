# Implementation and delivery tasks

## Plan context

- Proposal: [proposal.md](proposal.md). Design: [design.md](design.md). Specs:
  - [processing-match](specs/processing-match/spec.md);
  - [header-workflow-status](specs/header-workflow-status/spec.md).
- Reuse recommendation: extend Match's own hold, the inbox, the wake sweep and the `match_advice` tool, with no new dependency (proposal, "Reuse and dependency assessment").
- Change name: `bi-051-match-something-else-follow-ups`. Legacy ID: BI-051.
- Before the first delivery PR, resolve PM-1 and PM-5 ([design, Risks and open decisions](design.md#risks-and-open-decisions)) with Mitch. The tasks are written to the recommendations.
- Prerequisites:
  - BI-048 (`bi-048-match-with-examine`) PR-A merged: `match_advice`, `routeQuestion`, the eligible-lead rule, `operator_only` and tools `/2`.
  - BI-050 (`bi-050-match-provisional-answers`) PR-A merged: the operator-only refusal the reply's reopened question relies on, and the sequence test task 2 extends (BI-048's base generator, as BI-050 extends it).
  - BI-022's sync and archive before this change's sync: `processing-match` exists only as BI-022's delta.

## Completion and commit ordering

Complete and verify a checkbox action, then check it before committing the work it covers, staging `tasks.md` in the same commit. Review, publication, CI and merge actions stay unchecked until they happen.

## Task map and dependencies

| Task                                  | Type          | Prerequisites                                    | Acceptance                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------- | ------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Something else to the Examine lead | Behaviour     | BI-048 PR-A, BI-050 PR-A                         | processing-match: "Something else goes…", "When a follow-up ends", "Answers to a follow-up's questions after it ends", "Follow-up actions are checked against the lot", "Something else without an eligible lead is held"; header-workflow-status: "Follow-ups in the activity popover", "Examine's follow-up question in the activity popover" |
| 2. Sequence test: follow-ups          | Test          | 1, BI-050 task 3                                 | State-table invariants in design                                                                                                                                                                                                                                                                                                                |
| 3. Live VM check of a follow-up       | Qualification | 1–2                                              | Proposal outcome                                                                                                                                                                                                                                                                                                                                |
| 4. Sync specs and archive             | Docs          | 1–3, BI-048 and BI-050 archived, BI-022 archived | All                                                                                                                                                                                                                                                                                                                                             |

## PR delivery map

| Bundle                | Outcome and included work                                                                                                                                                 | Tasks | Why this boundary                                                                                                                                           | Prerequisites and order                                                                                                                                     | Branch and subject                                                                                                                    | Gates                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR-A Follow-up        | Something else on an Examine-owned question goes to the lead, and the sequence test covers it                                                                             | 1, 2  | An inbox and follow-up change, reviewable alone. Its reply reopens an operator-only question from BI-048 and BI-050, and task 2 extends BI-050's generator. | BI-048 PR-A and BI-050 PR-A merged. Base `main`. Migration: follow-up table, `follow_up_id`, the advice reply columns and the `match_follow_up` inbox kind. | `feat/bi-051-match-something-else-follow-ups`; `feat(bi-051-match-something-else-follow-ups): send Something else to Examine`         | `pnpm contracts:check`; `pnpm test:intake` (fast, including `src/processing/match/work.test.ts`); the PG files `src/processing/match/settle.service.integration.test.ts`, `tests/functional/pg/processing/match-follow-up.test.ts` (new: follow-up outcomes, context check, linked asks), `src/agents/tools/handlers.service.question-steps.integration.test.ts`, `src/processing/currentness.service.revisions.integration.test.ts` (wake), `src/header/work.service.match-work.integration.test.ts` and `tests/functional/pg/processing/match-follow-up-sequence.test.ts` (task 2, with its 500-seed search), each run alone with `pnpm --filter @invimport/intake-server exec tsx --test --test-global-setup=tests/support/global-setup.ts <file>` (the full tier runs in CI); `pnpm typecheck`, `pnpm lint:frontend`, `pnpm test:frontend`, `pnpm build`; a demo recording. Independent review, CI green. |
| PR-E Live VM check    | A Something else follow-up on the agent VM                                                                                                                                | 3     | Needs every behaviour merged                                                                                                                                | PR-A merged; Mitch's go-ahead for the VM run.                                                                                                               | `test/bi-051-match-something-else-follow-ups-live`; `test(bi-051-match-something-else-follow-ups): check a follow-up on the agent VM` | The run record on the PR.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| PR-Z Sync and archive | Sync the delta specs and archive the change. After this pull request merges into `main`, remove its worktrees and local branches. The change is fully archived only then. | 4     | Closes the change                                                                                                                                           | All merged; BI-048, BI-050 and BI-022 archived.                                                                                                             | `docs/bi-051-match-something-else-follow-ups-archive`; `docs(bi-051-match-something-else-follow-ups): sync specs and archive`         | Overlap check, strict validation, no unchecked box, after this pull request merges into `main`, its worktrees and local branches are removed and the change is fully archived, review, CI green.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

PR-A takes the next free migration number when it is cut (`0069` is free today).

## 1. Something else to the Examine lead

- PR delivery: PR-A.

- Outcome: Something else on an Examine-owned question reaches an eligible lead, and the lot waits on its follow-up. A correction, a reply or Check again ends the wait; asking keeps the lot held. Research-owned Something else, and lots with no eligible lead, are held as today (PM-5). The popover and Processing › Match say the lot waits for Examine's follow-up.

- Scope:
  - `processing_match_follow_up`, `processing_match_follow_up_ask`, `processing_match.follow_up_id` and the advice `follow_up_id` and `reply` columns, with their migration, and the `match_follow_up` inbox kind.
  - Creating the follow-up in `settleAnswer`'s held branch, and ending it in `requestSearch`, `reopenMatch`, split, retirement and the lineage's supersession.
  - The follow-up context check, in the write-tool lock order, shared by the reply and `ask`: the follow-up's pins, the live Capture binding against the pinned binding and the row's, identity currentness and lot retirement, all under the same locks.
  - The reply path of `match_advice`, which reopens an operator-only question with the reply (PM-1) through `routeQuestion`.
  - An optional `follow_up_id` on `ask` for `/2` sessions: the subject taken from the locked follow-up, a mismatched subject refused with `follow_up_subject_mismatch`, and a `processing_match_follow_up_ask` row inserted for the question asked, or for a returned existing or replacement question only after checking it is open, about the same lot and from the same lineage. Every linked ask keeps its own row; none overwrites another.
  - `matchWork`'s follow-up count and the popover's wording, as the distinct requirements "Follow-ups in the activity popover" and "Examine's follow-up question in the activity popover" define it: the owning row in exactly one state, decided by whether any linked ask is open now, counting the lot once, the successor hold in both, and no hold counted by a successor that already finished the lot (design, Projection).

- Verification:
  - PG tests for each follow-up outcome, a finished lead woken, a late reply refused after a second Something else, Check again landing between delivery and each of reply, ask and a correction, Change on a held lot ending the follow-up, a late answer to a linked ask reaching the lineage without touching Match while its attempt is current, a Research-owned question held as today, and a `/1` lead held as today;
  - PG regressions: a Review rebind with the drift sweep held back refusing a reply and an ask, with nothing reopened or linked; a retired lot refusing both; an ask naming the whole batch or another lot refused; an ask returning an existing question about another lot linking nothing; a returned replacement question about the same lot linked; two distinct linked asks answered in either order, the lot waiting for you until both are answered;
  - a `match-work` fast test for the owning row's two states (no open linked ask; at least one open linked ask, counted once), the successor hold in each, and a successor that already finished the lot;
  - popover and Match frontend tests.

- Requirement (plan review round 4, finding 7): replacing a question linked to an open follow-up through ordinary `ask`, without `follow_up_id`, either inherits and validates the active link or is refused; this task picks one and records it in `notes.md`. Test: a PG regression in `tests/functional/pg/processing/match-follow-up.test.ts`, and the seeded case in task 2.

- Requirement (plan review round 4, finding 8): a linked ask's late answer reaches the lineage only while the asking attempt is current; when the attempt is replaced, the old ask closes and nothing transfers. Test: a PG regression in `tests/functional/pg/processing/match-follow-up.test.ts`, Start fresh then a late answer, refused with `stale_question` and the lot no longer waiting for you.

- Requirement (plan review round 5, finding 5): the transaction that splits or retires a lot closes every open question linked to its follow-ups, open or ended, so no answer is delivered for a retired lot. Test: a PG regression in `tests/functional/pg/processing/match-follow-up.test.ts`, a quantity answer to a linked ask after a split with the same Examine attempt current, refused with `stale_question`, no Capture edit and no inbox item.

- [ ] 1.1 RED: the tests above.

- [ ] 1.2 GREEN: follow-up state, routing, reply reopen, wording.

- [ ] 1.3 Refactor and run the checks.

## 2. Sequence test: follow-ups

- PR delivery: PR-A.

- Outcome: the base generator (BI-048 task 4, as BI-050 task 3 extends it) extended with Something else, the follow-up item, reply, ask (including a second distinct ask, a replacement ask for one follow-up and a replacement through ordinary `ask` with the follow-up ID omitted), operator answers to linked asks in any order, Check again, Change on a held lot, split, Review rebinds with the drift sweep held back, lot retirement, and attempt replacement (Start fresh) landing between the lead's tool calls (plan review round 5, non-blocking). A lead turn stays a sequence of separate tool calls (read the inbox, read evidence, then reply or ask), and Review events land in every gap between them as well as between turns. The design's state-table invariants are checked after every step. Task 1's transaction-level scenario tests stay.

- Scope: `tests/functional/pg/processing/match-follow-up-sequence.test.ts`, adding events and invariants to the shared generator in `tests/support/match-sequence.ts` without copying it. The invariants include: while a follow-up is open, the lot waits for you exactly when some linked ask is open; after attempt replacement, neither a stale reply or ask from the old attempt nor a late answer to its linked ask reaches the new attempt; and no linked ask of a split or retired lot is open.

- Verification: a seed search of at least 500 seeds. It prints the seed and the sequence when it fails.

- [ ] 2.1 Extend the generator and invariants.

- [ ] 2.2 Run the seed search, fixing or recording each failure as a regression.

## 3. Live VM check of a follow-up

- PR delivery: PR-E.

- Outcome: one run on `bench-agent-m1-local`, after Mitch's go-ahead. A Something else follow-up reopens or corrects a lot.

- Verification: the run record attached to the PR.

- [ ] 3.1 Ask Mitch for the go-ahead.

- [ ] 3.2 Run, and attach the record.

## 4. Sync specs and archive

- PR delivery: PR-Z.

- [ ] 4.1 Reconcile `tasks.md`.

- [ ] 4.2 Run `pnpm openspec:overlap --change bi-051-match-something-else-follow-ups`.

- [ ] 4.3 Sync the delta specs.

- [ ] 4.4 Record open items in `notes.md`, archive and repair active links to the archive.

After the sync-and-archive pull request merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.
