# Implementation notes

Planned; no delivery PR has started.

## Changes to the plan

### Split into four changes (2026-12-11)

Plan reviews kept finding about ten blocking issues a round, because the plan's four features reach different safety-critical paths. Mitch decided on 2026-12-11 to keep all four in scope but plan and review each as its own change. This change keeps Advice only.

| Part                                                                     | Now in                                                                                 | Index  | Old tasks → new tasks                                                                                       | PM items   |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------- | ---------- |
| Advice, tools `/2`, `routeQuestion`, `operator_only`, "Examine suggests" | `bi-048-match-with-examine` (this change)                                              | BI-048 | 1 → 1, 2 → 2, 3 → 3, the advice part of 10 (live check) → 5, 11 (sync and archive, this change's share) → 6 | PM-2, PM-6 |
| Outcome levels and stock without a code, validation and apply            | [`bi-049-match-outcome-levels`](../bi-049-match-outcome-levels/)                       | BI-049 | 8 → 1, 9 → 2                                                                                                | PM-3, PM-8 |
| Provisional answers, Confirm before approval, their sequence test        | [`bi-050-match-provisional-answers`](../bi-050-match-provisional-answers/)             | BI-050 | 4 → 1, 5 → 2, 7 → 3, the provisional part of 10 → 4                                                         | PM-4, PM-7 |
| Something else follow-ups and their sequence test                        | [`bi-051-match-something-else-follow-ups`](../bi-051-match-something-else-follow-ups/) | BI-051 | 6 → 1, 7b → 2, the follow-up part of 10 → 3                                                                 | PM-1, PM-5 |

- The "old tasks → new tasks" column maps to each change's current task numbers. This change's task 4, the base sequence test, was added in round 1; at the split, its live check and archive were tasks 4 and 5 (see round 1's renumbering below).
- Old PR-B, PR-C and PR-D became the new changes' PR-A. Old PR-E split into one live check per agent change; outcome levels has no agent path, so it has none.
- Each design section, decision, state-table row and risk moved to the change that builds it. Shared parts stay here, where they are built first: "Rollout needs a second stage tool profile", `routeQuestion` and the eligible-lead rule, `questionAnswerableNow` and `operator_only`. The later changes reference them by name.
- Two state-table rows were split by the column or kind each change adds: `processing_match_advice`'s `follow_up_id` and `reply` columns, and the `match_follow_up` inbox kind, moved to `bi-051-match-something-else-follow-ups`.
- The delta specs were split by requirement, so that no two of the four changes modify the same requirement (the overlap check fails when two active changes have pending operations on one requirement):
  - "The match question" is modified only by `bi-049-match-outcome-levels`. Its "Examine suggests" sentence moved to this change's added requirement "The question shows Examine's advice".
  - "Match questions are pinned" is modified only here, for advice. The provisional and follow-up pinning moved to added requirements in those changes.
  - The `match_follow_up` half of "Second stage tool profile" moved to `bi-051-match-something-else-follow-ups`, whose requirements already limit follow-ups to a lead sealed with the second profile.
  - The activity popover requirement was split between `bi-050-match-provisional-answers` and `bi-051-match-something-else-follow-ups`.
  - Strict validation flagged two requirements as too long after the split, so "When a follow-up ends" gave its last sentence to a new requirement, "Something else without an eligible lead is held".
- The index entry was renumbered from BI-041 to BI-048, since `main` already uses BI-041 for "Test kinds and a shared test kit".
- The plan review history below covers the plan before the split. Each new change starts its own review history.

## Unexpected challenges

None yet.

## Decisions made during implementation

None yet.

## Plan review

The full reports are on the plan PR. Each round's dispositions are folded into the design. Rounds before the split are headed "combined plan"; rounds since the split are numbered per change.

### Round 1 (2026-12-11, gpt-6.2-sol on 67a86064)

The review covered all four changes and found 8 blocking findings and one non-blocking one. Findings 1–3 are `bi-049-match-outcome-levels`', 4 is `bi-050-match-provisional-answers`', 6–8 are `bi-051-match-something-else-follow-ups`'; each change's notes record its own. This change's:

- **Finding 5 (blocking): no seeded sequence test in this change, and later tests injected Review events only inside one locked call.** Fixed: task 4, "Sequence test: advice", in PR-A, is the base generator. A lead turn is separate tool calls (read the inbox, read the batch or fetch evidence, `match_advice`), and Review events (identity edits, Undo, removal, Check again new, equivalent or replacing, Change, operator answers, stale retries) land in every gap between them. The design's verification strategy lists its invariants. The live check is now task 5 and sync task 6. BI-050 task 3 and BI-051 task 2 extend the generator.
- **Non-blocking: the helper description was stale.** Fixed: the proposal, design and tasks describe `matchOwningStage(lot, researchOwned)` with `researchOwnedLots` as `main` has it (`processing/match/work.ts`, merged in #600), including identify outcomes as Research-owned. The PR-G2c gate stays. The index's archive prerequisites are added for BI-050 and BI-051 (BI-048's and BI-049's already listed theirs).

**Pre-review impact check.** Line numbers are at 67a86064, before the fixes.

- Search: `grep -rn "researchRan\|not yet in .main"` → `bi-048-match-with-examine/proposal.md:21`, `design.md:10,38`, `tasks.md:13`, `bi-051-match-something-else-follow-ups/design.md:9`. All five updated; a second run finds none. `grep -rn "matchOwningStage"` → the same files plus `bi-050-match-provisional-answers/design.md:66`, which names the helper without its arguments and needs no change.
- Search: `grep -rn "between the advice tool's read and its write"` → `bi-050-match-provisional-answers/design.md:131`, `tasks.md:78`, `bi-051-match-something-else-follow-ups/design.md:79`, `tasks.md:63`. All four now extend this change's generator with gaps between separate tool calls; a second run finds none.
- Readers of the new task: BI-050's and BI-051's task prerequisites and PR gates now name it; the index's BI-048 size line mentions it.
- Task renumbering (4 → 5, 5 → 6): the task map, PR map and checkbox IDs in `tasks.md`; no other artefact cites this change's task numbers except the split table below, which records the numbering at the split and is left as history.

### Round 2 (2026-12-11, gpt-6.2-sol on 028b350c)

The review covered all four changes and found 8 blocking findings and one non-blocking one. Findings 2–6 are `bi-049-match-outcome-levels`', 7 and the non-blocking one are `bi-050-match-provisional-answers`', 8 is `bi-051-match-something-else-follow-ups`'; each change's notes record its own. Findings 2–6 led to restructuring `bi-049-match-outcome-levels` so it no longer designs its apply side against BI-042's and BI-043's unmerged plans; its notes record that decision. This change's:

- **Finding 1 (blocking): the display could show advice the write path would refuse.** Verified: the display rule checked the open question, its revisions and a pending search only. A search that settles `unavailable` advances `settledGeneration` and sets the lot `unavailable` but leaves the question open and its revisions unchanged (`processing/match/settle.ts`, the `unavailable` step), and a Review rebind changes the live binding before the drift sweep requests a search (`answerRefusal`, `processing/match/answers.ts`). Both make `match_advice` refuse while the display still showed "Examine suggests". Fixed: "When advice shows" calls `questionAnswerableNow`, the predicate the write path calls, so the two can't disagree; the drawer and Needs you take the mark from the Match read. `main` already projects the popover's answerable set through `answerRefusal` (`processing/match/work.ts`), so the read can call it the same way. Added: two scenarios on "The question shows Examine's advice" (a search that couldn't run, a rebind before the drift search), PG tests for both with the question still open (task 1), and both events in the base generator with the invariant that advice never shows while the predicate is false (task 4).

**Pre-review impact check.** Line numbers are at 028b350c, before the fixes.

- Search: `git grep -n -e "When advice shows" -e "advice shows" -e "no search is pending"` over the four changes → this change's `design.md:46,92,114`, `tasks.md:28,54`, `specs/processing-match/spec.md:25` and this file's history (`notes.md:74`). `design.md:46` holds the rule and now names the predicate; `design.md:92` (state table) and `tasks.md:28` refer to the rule by name and follow it; `design.md:114` and `tasks.md:54` now name the new events and the predicate; `spec.md:25` (shown again after an equivalent search) still holds, since the predicate is true again then.
- Search in `intake-server/src`: `grep -rn "answerRefusal(\|requireAnswerable("` → `answers.ts:133,189,196,374,415` and `work.ts:221`. Each caller already uses the one predicate; `questionAnswerableNow` is extracted from it (task 1), and the Match read becomes another caller. No copy of its checks is added.
- Siblings that show agent state on a question: BI-050's provisional card shows a settled decision, not advice on an open question, so the rule doesn't apply; BI-051's reply reopens a question, whose advice then follows this rule.
- Set and clear: no stored field changes. Advice rows are unchanged; only when they show changes, and that is derived on each read.

### Round 3 (2026-12-11, gpt-6.2-sol on 4cf729fd)

The review covered all four changes and found 8 blocking findings and two non-blocking ones. Finding 1 is this change's; 2–6 are `bi-049-match-outcome-levels`', 7 is `bi-050-match-provisional-answers`', 8 is `bi-051-match-something-else-follow-ups`'; each change's notes record its own. This change's:

- **Finding 1 (blocking): a valid question could be too large for its inbox item.** Verified: the design put the candidates' stored facts in the `match_question` item and sent it in the question's transaction; `agent_session_inbox.payload` allows 32,768 bytes of jsonb text for every kind but `instruction` (migrations `0018`, `0030`), while a question may hold five candidates (`MAX_MATCH_CANDIDATES`), each with up to 104 missing-field entries and 256-character labels (`contracts/src/match.ts`). Fixed: the item is a bounded notice (question ID, pins, `operator_only`, option IDs, candidate pks and clipped names) within a named `MAX_MATCH_QUESTION_ITEM_BYTES`, measured as jsonb text. The full facts come from a new read-only tool, `read_match_question`, offered with `match_advice` to a `/2` Examine lead, for questions whose item went to its lineage, returning the stored question bytes in bounded pages (one per candidate). No existing tool fit: `read_batch`'s Match section is the latest search's `MatchLot`, not the stored question that `candidate_fact` references resolve against (`agents/tools/server.ts`, `contracts/src/brief.ts`, `processing/match/read.ts`). Added: a requirement, "The lead reads the question it was told of", with a maximum-size scenario; "Stage tool sets" lists the tool; a PG test inserts a maximum-size valid question's item through the real inbox insert and commits the settlement; a fast test checks the builder's worst case and every page against their bounds; refusal tests for the read; the generator's lead turn gains the read (design, "Examine learns of its questions through one routing helper", state table, verification; tasks 1, 2 and 4).
- **Non-blocking: stale task numbers in the split table.** Fixed: old task 10's advice part maps to task 5 (live check) and old 11 to task 6 (archive); a note says task 4 was added in round 1, with the split-time numbers kept as history.
- **Non-blocking: the delivery gates named file classes, not files.** Fixed: each delivery PR's gate names the fast and PG test files (existing and planned), the one-file PG command and the expanded frontend commands (`pnpm typecheck`, `pnpm lint:frontend`, `pnpm test:frontend`, `pnpm build`). The command `pnpm --filter @invimport/intake-server exec tsx --test --test-global-setup=tests/support/global-setup.ts <file>` follows the `test:pg` script's flags and is planned, not yet run.

**Pre-review impact check.** Line numbers are at 4cf729fd, before the fixes.

- Search: `git grep -n -e "stored facts" -e "match_question"` over the four changes and the index → this change's `design.md:7,28,39,60,62,68,80,90,99,101,116,118,120,126`, `proposal.md:94`, `specs/processing-agent-sessions/spec.md:31`, `tasks.md:36,51,68,69`, and `bi-050-match-provisional-answers/design.md:7,12,95`. `design.md:68` held the item's contents and is rewritten; `design.md:101` (state table), `116` and `118` (verification), `proposal.md:94` and `tasks.md:36,69` now name the bounded item and the read; `design.md:28,39` (advice names its item) still hold, since advice still cites the item; `design.md:60,62` (stored facts, not photos) still hold, since the read returns the same stored facts. BI-050's matches name the field and helpers only.
- Search: `git grep -n -e "read the batch or fetch evidence" -e "read the inbox, read evidence"` → this change's `design.md:120`, `tasks.md:97`, `notes.md:46` (history); `bi-050-match-provisional-answers/design.md:157`, `tasks.md:81`; `bi-051-match-something-else-follow-ups/design.md:100`, `tasks.md:63`. This change's and BI-050's lead turns now include `read_match_question`; BI-051's follow-up turn reads a `match_follow_up` item, whose Something else text is at most 2,048 characters (`contracts/src/processing.ts`, `text`), within the inbox limit, so it needs no read and is unchanged.
- Search: `git grep -n -e "read_guide and match_advice" -e "and match_advice for a" -e "adding \`match_advice\`"`→`specs/processing-agent-sessions/spec.md:9,25`, `tasks.md:50`, and `design.md:89`. All four now list `read_match_question`with`match_advice`, so `stageToolSet\` stays the one list admission and the tool server read.
- Search in `intake-server/src`: `grep -n "32768\|32_768"` → `processing/session-answers.ts:43` (`requireInboxPayloadFits`, the measurement the item bound reuses), `agents/tools/handlers.ts:2101` (session envelopes, not inbox items), `processing/currentness.ts:194` and others unrelated to the inbox. Only migration `0030`'s constraint bounds the item.
- Set and clear: the item's fields shrink; nothing new is stored. The read is derived from the stored question and the delivered item, both immutable, so it adds no state to the table beyond the item row's changed fields.

### Round 4 (2026-12-11, gpt-6.2-sol on 9058cb38)

The review covered all four changes and found 8 blocking findings and one non-blocking one. Finding 1 is this change's; 2–5 and the non-blocking one are `bi-049-match-outcome-levels`', 6 is `bi-050-match-provisional-answers`', 7 and 8 are `bi-051-match-something-else-follow-ups`'; each change's notes record its own.

**Decision (Claude, 2026-12-11): fold, don't design.** Rounds 1–4 each found about eight new mechanism-level gaps in code not yet written, and fixing each in the plan opened new ones. So each round-4 finding is folded into its owning task as a stated requirement and a named test, and the delivery PR designs the mechanism under its own review. The plan's spec or scenario text changes only where it promised something that couldn't be met as written (BI-048 finding 1's design claim, BI-049 findings 2–4, BI-051 finding 8).

- **Finding 1 (blocking): the question read's first page could exceed the entry bound.** Verified: the design put keys, notes and steps on page one under `BRIEF_ENTRY_MAX_BYTES` (192 KiB, `processing/brief-pages.ts:19`), and the reviewer measured 220,165 bytes for that page with no candidate; `MatchQuestion` carries steps, up to `MAX_MATCH_KEYS` keys, 32 notes and five candidates (`contracts/src/match.ts:264–280`). Folded: the design's claim is replaced (design, "The full facts come from an authorised read"): every section is paged by serialised byte size and none is assumed to fit one page. Task 1 states the requirement, decides how items split (including one item larger than the bound) and names the regression, every section at its maximum at once in `tests/functional/pg/processing/match-advice.test.ts`; the design's fast test and the spec's maximum-size scenario now cover every section.

**Pre-review impact check.** Line numbers are at 9058cb38, before the fixes.

- Search: `git grep -n -e "first page" -e "one per candidate" -e "candidate's stored facts"` over the four changes → this change's `design.md:62,78`, `specs/processing-match/spec.md:53`, `tasks.md:51`; `bi-049-match-outcome-levels/design.md:92,150` and `tasks.md:56` (InvenTree stock pages, unrelated). `design.md:78`, `spec.md:53` and `tasks.md:51` now page by size; `design.md:62` (advice compares stored facts) still holds.
- Readers of the pages: the lead's turn in task 4's generator reads the question by page and needs no change; advice's `candidate_fact` references resolve against the stored bytes, not pages, so paging doesn't move them.
- Set and clear: nothing stored changes; pages are derived from the immutable question bytes on each read.

**Review bar for round 5.** Round 5 judges only plan-level matters: contradictions within or between the four changes; ownership of requirements and deltas; dependencies and order; whether each planned approach can meet its spec against current code; and whether the state tables and seeded sequence tests are present. Gaps in how a mechanism works are recorded in the owning task as a requirement and a named test, for its delivery PR's own review, not fixed in the plan.

### Round 5 (2026-12-11, gpt-6.2-sol on 92200ab2), final

The review covered all four changes, under round 5's bar, and found 5 blocking findings and two non-blocking ones. Finding 1 is this change's; 2, 3 and the first non-blocking one are `bi-049-match-outcome-levels`', 4 is `bi-050-match-provisional-answers`', 5 and the second non-blocking one are `bi-051-match-something-else-follow-ups`'; each change's notes record its own. All five blocking findings were fixed as small text changes in commit `docs(bi-048-match-with-examine): fix plan review round 5 findings`; the non-blocking ones were added to their owning tasks.

- **Finding 1 (blocking): the routing invariant required a notice that routing never sends.** Verified: routing runs only when a question opens (design, "Examine learns of its questions through one routing helper"), but the sequence invariant (design, verification strategy) and the spec's "Examine advises on the match questions it owns" asked for an item on every open Examine-owned question of a `/2` lead, so a question opened under a `/1` lead and still open after Start fresh reseals as `/2` broke it. Fixed by scoping, not by rerouting on a lead change:
  - design: a new routing bullet says routing never reruns when the lead changes, and a question that opened with no eligible lead gets no notice later and stays operator-only, even after Start fresh;
  - design, sequence invariant: an open question has an item delivered to the lineage that was eligible when it opened, and none when it opened with no eligible lead;
  - spec: "Examine advises on the match questions it owns" is scoped to questions opened while the batch's current Examine lead has the second profile, and a new requirement, "A question is told to a lead only when it opens", with the scenario "A question opened before Start fresh", says a later lead is never told and only the operator answers (a separate requirement because strict validation flags requirement text over 500 characters);
  - tasks: task 2's outcome, its PG test list (a `/1`-lead question without an item after Start fresh) and the task map's acceptance.

**Pre-review impact check.** Line numbers are at 92200ab2, before the fixes.

- Search: `grep -rn -e "eligible lead" -e '/2` lead'`over the four changes (notes excluded) → this change's`design.md:85,93,120,141`, `tasks.md:61,70`, `specs/processing-agent-sessions/spec.md:37`; `bi-051-match-something-else-follow-ups/design.md:27,29,80,83`, `tasks.md:24,42`, `specs/processing-match/spec.md:75`. `design.md:93,141`and`tasks.md:70`now carry the opening-time rule;`design.md:85`(the definition) and`design.md:120`(the item is sent only to an eligible`/2`lead, at opening) are unchanged;`processing-agent-sessions` `spec.md:37`and`tasks.md:61\` test two leads sealed before questions open, so they still hold. BI-051's matches route Something else at answer time, a separate path that already requires an eligible lead then; unchanged.
- Readers of the notice: `read_match_question` and `match_advice` both require the item delivered to the lead's lineage (design, "The full facts come from an authorised read"; `match_advice` carries its item), so a question without an item can't be read, advised on or (through BI-050) answered by a later lead. That is what makes "only the operator answers it" true.
- Set and clear: nothing stored changes; `routeQuestion` still writes the item once, at opening.

These fixes were not reviewed again: the plan reached its five-round limit with round 5, so they stand as written and each delivery PR's own review checks them against its code.

### Combined plan round 1 (b70ca6ac, 10 blocking)

- **Classes:** a gate on a shared preparation and approval helper; no transition contract between answers, Change and Confirm; advice evidence the agent can't reach and too few pins; Research-owned Something else routed to a lead that can't run; follow-up state without an identity; level reads that can't settle levels; new apply writes without contracts; a rollout that broke sealed `/7` sessions; a task split across PRs; additive specs that left BI-022's contracts in force.
- **Dispositions:** all fixed in the plan. Candidate photos (PM-6), stock add (PM-3) and Research-owned follow-ups (PM-5) were deferred. The approval gate moved to `requireMatchValidations`; tools `/2` keeps `/1` sessions valid; task 7 split into 7 and 7b; the specs use modified blocks copied from BI-022.

### Combined plan round 2 (e0c334b2, 9 blocking)

- **Classes:**
  - Immutable authority records: Confirm updated an immutable answer row (finding 1).
  - Lock order and one transaction: the provisional answer released or reversed locks between checks and the write (2); the follow-up's reply, ask and Change paths had no transaction-checked context (9).
  - Two surfaces from one policy: the tool server and native admission listed tools separately (3).
  - Staleness of derived records: advice pinned the search generation, so an equivalent search stranded it (4); level facts were outside the covered fingerprint (7).
  - Absence proved from partial reads: a capped stock page (5); "every candidate differs" over capped, positive-only facts (6).
  - Frozen apply authority: the new effects had no typed plan bindings or recovery checks (8).
- **Dispositions:**
  1. Fixed: immutable `processing_match_provisional` and `processing_match_confirmation` rows, and a live Review › Ready notice.
  2. Fixed: `match_advice` runs in one write-tool transaction (Capture, job, attempt and session, Match), re-runs every check, then calls the answer core with its locking moved to callers. The claim that approval might not take Capture first was wrong and is corrected (`review/approve-preparation.service.ts`).
  3. Fixed: `stageToolSet(manifest)` feeds both `sessionToolNames` and the tool server; the `/7` decoder and claim guard accept `/1` or `/2`; admission tested through both adapters.
  4. Fixed: pins are question ID, outcome revision and identity revision; a "when advice shows" rule; `routeQuestion` at every question-opening path.
  5. Fixed: complete `everyRow` reads give an uncoded stock fact (`none`, `some` with a digest, `unknown`) separate from the display sample.
  6. Deferred as PM-7: New Part is advice only.
  7. Scoped and fixed: levels only for candidate-backed decisions (PM-8 defers the rest); level and uncoded stock facts join the covered fingerprint.
  8. Fixed: `bench-effects-plan/4` with typed references, preconditions, receipts, recovery checks and `level_conflict`.
  9. Fixed: one follow-up context check for reply and `ask`; `reopenMatch` ends a follow-up; a linked ask's late answer leaves Match alone; corrections end the follow-up by requesting a search or retiring the lot.
- **Pattern:** two rounds found staleness and ordering cases in Match state. The shared rule is now written down: every derived record names its pins, every path that changes those pins is listed in the state table, and the sequence tests (7, 7b) generate the events, including equivalent searches and Change on a held lot.

### Impact check before round 3

- **Readers of changed state:**
  - Provisional and confirmation rows: `provisionalRefusals`, the live notice, Processing › Match's card, Confirm, the sequence invariants.
  - Advice pins and the display rule: the Match read, the drawer, Needs you, `match_advice`.
  - `operator_only`: the provisional check, `routeQuestion`'s item.
  - Level and uncoded stock facts: `nextStep` through `coveredOf` and `questionCoveredOf`, `validationFindings`, the provisional check, the preparation tree.
  - The `/4` plan: the decoder, preconditions, dispatch, receipts, `effects-sent-body.service.ts`.
  - The follow-up row and `follow_up_id`: the context check, `matchWork`, the popover.
- **Sibling call sites, by search** (`grep -rnF` over `intake-server/src` and `contracts/src`):
  - `openMatchQuestion(`: `settle.ts:583`, `identity-work.ts:421`, `commands.ts:277`. All three call `routeQuestion`, as does the reply reopen.
  - `requestSearch(`: `identity-work.ts:408,520,732`, `correction.ts:253,328,344`, `choice.ts:98`, `stable-identity.ts:254,264`, `commands.ts:200,345,435`. The end rule lives in `requestSearch` itself, so every caller ends the follow-up.
  - `insert(processingMatchAnswers)`: `answers.ts:304` only. The provisional row is inserted beside it in the same core.
  - `sessionToolNames(`: `session-runner.ts:1348` only; it reads `stageToolSet`.
  - `STAGE_TOOL_PROFILE`: `session-input.ts:2,108,179`, `stage-policy.ts:2,7,60`, `contracts/src/stage-input.ts:17,66`. Each moves to the `/1`-or-`/2` rule.
  - `coveredOf(` and `questionCoveredOf(`: `settle.ts:121,560`, `answers.ts:431`, `choice.ts:113`, `outcome.ts:110,294,296`. All read the same fingerprint, so the level facts reach each.
  - `closeQuestion(`: `answers.ts:417`, `settle.ts:210,644,676`, `choice.ts:109`. Closing a question hides its advice by the display rule; none needs its own change.
- **Ordering:** the provisional answer's checks and write now share one transaction in Capture, session rows, Match order. Confirm takes Capture before Match, as approval does. The follow-up end runs inside `requestSearch` and `reopenMatch`, before their new search or question.
- **Set and clear:** the provisional and confirmation rows are set once and never cleared; Change makes a new active answer instead. `follow_up_id` is set with the follow-up and cleared by each end path in the transaction that ends it, which may be a later turn or a retry of that path.

## Open items

- PM-2 and PM-6 await Mitch before the first delivery PR ([design, Risks and open decisions](design.md#risks-and-open-decisions)). The other PM items moved with their parts (see the split above).
