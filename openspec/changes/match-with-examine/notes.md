# Implementation notes

Planned; no delivery PR has started.

## Changes to the plan

### Split into four changes (2026-12-11)

Plan reviews kept finding about ten blocking issues a round, because the plan's four features reach different safety-critical paths. Mitch decided on 2026-12-11 to keep all four in scope but plan and review each as its own change. This change keeps Advice only.

| Part | Now in | Index | Old tasks → new tasks | PM items |
| --- | --- | --- | --- | --- |
| Advice, tools `/2`, `routeQuestion`, `operator_only`, "Examine suggests" | `match-with-examine` (this change) | BI-048 | 1 → 1, 2 → 2, 3 → 3, the advice part of 10 → 4, 11 → 5 | PM-2, PM-6 |
| Outcome levels and stock without a code, validation and apply | [`match-outcome-levels`](../match-outcome-levels/) | BI-049 | 8 → 1, 9 → 2 | PM-3, PM-8 |
| Provisional answers, Confirm before approval, their sequence test | [`match-provisional-answers`](../match-provisional-answers/) | BI-050 | 4 → 1, 5 → 2, 7 → 3, the provisional part of 10 → 4 | PM-4, PM-7 |
| Something else follow-ups and their sequence test | [`match-something-else-follow-ups`](../match-something-else-follow-ups/) | BI-051 | 6 → 1, 7b → 2, the follow-up part of 10 → 3 | PM-1, PM-5 |

- Old PR-B, PR-C and PR-D became the new changes' PR-A. Old PR-E split into one live check per agent change; outcome levels has no agent path, so it has none.
- Each design section, decision, state-table row and risk moved to the change that builds it. Shared parts stay here, where they are built first: "Rollout needs a second stage tool profile", `routeQuestion` and the eligible-lead rule, `questionAnswerableNow` and `operator_only`. The later changes reference them by name.
- Two state-table rows were split by the column or kind each change adds: `processing_match_advice`'s `follow_up_id` and `reply` columns, and the `match_follow_up` inbox kind, moved to `match-something-else-follow-ups`.
- The delta specs were split by requirement, so that no two of the four changes modify the same requirement (the overlap check fails when two active changes have pending operations on one requirement):
  - "The match question" is modified only by `match-outcome-levels`. Its "Examine suggests" sentence moved to this change's added requirement "The question shows Examine's advice".
  - "Match questions are pinned" is modified only here, for advice. The provisional and follow-up pinning moved to added requirements in those changes.
  - The `match_follow_up` half of "Second stage tool profile" moved to `match-something-else-follow-ups`, whose requirements already limit follow-ups to a lead sealed with the second profile.
  - The activity popover requirement was split between `match-provisional-answers` and `match-something-else-follow-ups`.
  - Strict validation flagged two requirements as too long after the split, so "When a follow-up ends" gave its last sentence to a new requirement, "Something else without an eligible lead is held".
- The index entry was renumbered from BI-041 to BI-048, since `main` already uses BI-041 for "Test kinds and a shared test kit".
- The plan review history below covers the plan before the split. Each new change starts its own review history.

## Unexpected challenges

None yet.

## Decisions made during implementation

None yet.

## Plan review

The full reports are on the plan PR. Each round's dispositions are folded into the design.

### Round 1 (b70ca6ac, 10 blocking)

- **Classes:** a gate on a shared preparation and approval helper; no transition contract between answers, Change and Confirm; advice evidence the agent can't reach and too few pins; Research-owned Something else routed to a lead that can't run; follow-up state without an identity; level reads that can't settle levels; new apply writes without contracts; a rollout that broke sealed `/7` sessions; a task split across PRs; additive specs that left BI-022's contracts in force.
- **Dispositions:** all fixed in the plan. Candidate photos (PM-6), stock add (PM-3) and Research-owned follow-ups (PM-5) were deferred. The approval gate moved to `requireMatchValidations`; tools `/2` keeps `/1` sessions valid; task 7 split into 7 and 7b; the specs use modified blocks copied from BI-022.

### Round 2 (e0c334b2, 9 blocking)

- **Classes:**
  - Immutable authority records: Confirm updated an immutable answer row (finding 1).
  - Lock order and one transaction: the provisional answer released or reversed locks between checks and the write (2); the follow-up's reply, ask and Change paths had no transaction-checked context (9).
  - Two surfaces from one policy: the tool server and native admission listed tools separately (3).
  - Staleness of derived records: advice pinned the search generation, so an equivalent search stranded it (4); level facts were outside the covered fingerprint (7).
  - Absence proved from partial reads: a capped stock page (5); "every candidate differs" over capped, positive-only facts (6).
  - Frozen apply authority: the new effects had no typed plan bindings or recovery checks (8).
- **Dispositions:**
  1. Fixed: immutable `processing_match_provisional` and `processing_match_confirmation` rows, and a live Review › Ready notice.
  2. Fixed: `match_advice` runs in one write-tool transaction (Capture, job, attempt and session, Match), re-runs every check, then calls the answer core with its locking moved to callers. The claim that approval might not take Capture first was wrong and is corrected (`review/approve-preparation.ts`).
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
  - The `/4` plan: the decoder, preconditions, dispatch, receipts, `effects-sent-body.ts`.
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
