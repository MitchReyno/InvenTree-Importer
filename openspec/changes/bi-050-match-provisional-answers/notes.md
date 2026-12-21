# Implementation notes

Planned; no delivery PR has started.

## Changes to the plan

### Split from `bi-048-match-with-examine` (2026-12-11)

Mitch decided on 2026-12-11 to split "Match with Examine" into four changes, so each is planned and reviewed on its own. This change holds the provisional answers part. See [`bi-048-match-with-examine`'s notes](../bi-048-match-with-examine/notes.md#changes-to-the-plan) for the whole split.

| Task here                                                         | Task in `bi-048-match-with-examine` before the split |
| ----------------------------------------------------------------- | ---------------------------------------------------- |
| 1. Provisional answers                                            | 4                                                    |
| 2. Confirm before approval                                        | 5                                                    |
| 3. Sequence test: advice, provisional answers, Change and Confirm | 7                                                    |
| 4. Live VM check of a provisional answer                          | The provisional part of 10                           |
| 5. Sync specs and archive                                         | 11 (this change's share)                             |

- Old PR-C became PR-A, and the provisional part of old PR-E became PR-E.
- PM-4 and PM-7 moved here with their recommendations and alternatives unchanged.
- `bi-048-match-with-examine` modifies "Match questions are pinned" for advice. So that no two of the Match changes modify the same requirement, this change states a provisional answer's pinning in its added requirement "Provisional answers within the app's checks", with the equivalent-search scenario moved there.
- The activity popover requirement was split: this change keeps the provisional answer half; `bi-051-match-something-else-follow-ups` keeps the follow-up half.

## Unexpected challenges

None yet.

## Decisions made during implementation

None yet.

## Plan review

Rounds 1 and 2 of the combined plan, in [`bi-048-match-with-examine`'s notes](../bi-048-match-with-examine/notes.md#plan-review), shaped this part: the approval gate on a shared helper and the missing transition contract (round 1), and the immutable confirmation record, one transaction for the provisional answer and New Part deferred as PM-7 (round 2, findings 1, 2 and 6).

### Round 1 (2026-12-11, gpt-6.2-sol on 67a86064)

The review covered all four changes; see [`bi-048-match-with-examine`'s notes](../bi-048-match-with-examine/notes.md#plan-review) for the round's other findings. This change's:

- **Finding 4 (blocking): moving locks couldn't let `match_advice` reuse `applyAnswers`.** Confirmed: the write tool holds a `LockedCapture` snapshot (`withSession`, `agents/tools/handlers.ts`), rebinding needs `OperatorCommandScope`'s mutation methods (`capture/repository.ts`), and `grantAgentWriter` (`processing/grants.ts`) has no insert on answer or outcome rows. Fixed: the decision logic is shared, with two narrow entries. `applyAnswers` keeps the operator's lock and scope; `provisionalBindAndSettle` takes a `ProvisionalBindPort` from the tool's locked Capture that can only relink the one lot to the decided Part's subject and commit one command. `grantAgentWriter` gains only the answer, outcome and provisional inserts and the bind's missing Capture columns, and a database guard keyed on `intake_agent_writer_marker` refuses an agent-writer answer without a provisional row. A PG test runs the full rebinding transaction as the provisioned agent writer role.
- **Finding 5 (blocking), this change's part.** Fixed: task 3 extends BI-048's base generator, with Review events in the gaps between the lead's separate tool calls rather than inside one locked call. The scenario tests stay.
- **Finding 8, this change's part.** This change's design said BI-051 would later turn its popover requirement into a modified block. Fixed: both changes keep distinct added requirements (design, Risks).

**Pre-review impact check.** Line numbers are at 67a86064, before the fixes.

- Search: `grep -rn "applyAnswers\|locking moved\|answer core"` over the four changes → this change's `proposal.md:58`, `design.md:39,50,107`, `tasks.md:9,48`, and `bi-048-match-with-examine/notes.md:58` (combined round-2 history, left as history). All of this change's now describe the shared logic and two entries.
- Search in `intake-server/src`: `grep -n "OperatorCommandScope\|lockCaptureForOperatorCommand"` in `processing/match/answers.ts` → the import, `bindTarget` and `applyAnswers`: the only operator-scope users the split touches. `grep -n "processing_match_answer" processing/grants.ts` → the API grant only; the agent writer has none today.
- Siblings: `bi-051-match-something-else-follow-ups`' reply reopens an operator-only question. It inserts question rows and updates Match rows, which the agent writer may already do (`grantAgentWriter`), and inserts no answer, so the database guard doesn't touch it.
- Ordering: the provisional entry runs after every advice check under the same locks, and the operator's entry is unchanged, so the transitions table needs no new row.

### Round 2 (2026-12-11, gpt-6.2-sol on 028b350c)

The review covered all four changes; see [`bi-048-match-with-examine`'s notes](../bi-048-match-with-examine/notes.md#plan-review) for the round's other findings, and [`bi-049-match-outcome-levels`' notes](../bi-049-match-outcome-levels/notes.md) for the restructure of its apply side. This change's:

- **Finding 7 (blocking): the deferred guard would see the question already closed.** Verified: `settleAnswer` inserts the answer and then calls `closeQuestion` in the same transaction (`processing/match/answers.ts`), so a deferred check of the question being open would refuse every valid provisional answer at commit. Fixed: the guard has two parts. A trigger that runs at once checks the provisional row when `provisionalBindAndSettle` inserts it, before `recordAnswer` and `closeQuestion`, under the held Capture, session and Match locks: question open, not `operator_only`, and the advice's option add stock or fill what's missing. The deferred constraint trigger checks only the same-question pairing of an agent-writer answer and its provisional row, both ways. The production-role PG test now asserts that the transaction **commits** and reads its rows back afterwards, and the refusal tests say which part refuses (design, "One decision core, two narrow entries", state table and verification; task 1).
- **Non-blocking: the index entry named only new stock.** Fixed: BI-050's index entry names add stock and add stock and fill what's missing, as the design's condition (a) does.
- **Prerequisite adjusted after `bi-049-match-outcome-levels`' restructure.** This change reads only BI-049's level and uncoded stock facts (PR-A), never its level effects. Its sync no longer waits for BI-049's archive, which now waits on the level effects and so on BI-043's archive. Its requirements describe the facts in their own words and modify no requirement BI-049 modifies (tasks, prerequisites, task map and PR map; index).

**Pre-review impact check.** Line numbers are at 028b350c, before the fixes.

- Search: `git grep -n -i -e "deferred constraint" -e "not open" -e "operator_only"` over this change → `design.md:12,39,54,90,126,130,148`, `proposal.md:59`, `tasks.md:13,55`. `design.md:54` held the guard and is rewritten; `design.md:130` (state table) and `148` (verification) and `tasks.md:55` now say which check runs when; `design.md:39,90` (condition (c), operator-only refusal) are the tool's own checks under the locks and still hold; the others name the field only.
- Search: `grep -rn -i "deferred c\|deferrable\|deferred trigger"` over the four changes → only this change's design and task 1. No other change adds a deferred check.
- Search in `intake-server/src`: `grep -rn "closeQuestion("` → `answers.ts:448` (in `settleAnswer`, after `recordAnswer`), `choice.ts:109`, `settle.ts:188,210,644,676`. Only `answers.ts:448` runs in the provisional transaction, which is why the open check must run before it; the others close questions in other transactions and don't touch provisional rows.
- Ordering: the provisional row now goes in before the answer row. `recordAnswer` and `closeQuestion` keep their order, and the operator's `applyAnswers` inserts no provisional row, so it is unchanged.
- Set and clear: the provisional row is still set once and never cleared; only when its checks run changed.
- Readers of BI-049's facts: the provisional conditions (design (b)) and the spec "Provisional add stock needs clear stock and levels"; neither reads a level effect, so the restructure changes nothing here but the archive wait.

### Round 3 (2026-12-11, gpt-6.2-sol on 4cf729fd)

The review covered all four changes and found 8 blocking findings and two non-blocking ones; see [`bi-048-match-with-examine`'s notes](../bi-048-match-with-examine/notes.md#plan-review) for the others. This change's:

- **Finding 7 (blocking): the guard checked the advice, not the decision.** Verified: the answer's decision and Part live in the answer row's own `answer_bytes` (`recordAnswer`, `processing/match/answers.ts:315–342`), so a valid add-stock advice row could pair with a different answer, New Part included. Fixed: the provisional row records the `decision` and `part_pk` it authorises; the immediate trigger also checks that they match the advice's option and the question's one Part candidate; the deferred trigger also checks that the answer's decoded decision and Part, and the outcome's `target_part_pk`, equal the row's. Both triggers are `SECURITY DEFINER` with a fixed `search_path`, as migration `0030`'s guard is. A production-role PG test commits a valid provisional row with a mismatched answer and expects the rollback (design, "One decision core, two narrow entries", state table, verification; task 1).
- **Finding 2's effect here.** BI-049 adds an `unresolved` level fact; condition (b) and "Provisional add stock needs clear stock and levels" now refuse it, with a scenario and fast and PG tests.
- **Non-blocking: the delivery gates named file classes, not files.** Fixed: each delivery PR's gate names the fast and PG test files (existing and planned), the one-file PG command and the expanded frontend commands (`pnpm typecheck`, `pnpm lint:frontend`, `pnpm test:frontend`, `pnpm build`). The command `pnpm --filter @invimport/intake-server exec tsx --test --test-global-setup=tests/support/global-setup.ts <file>` follows the `test:pg` script's flags and is planned, not yet run.

**Pre-review impact check.** Line numbers are at 4cf729fd, before the fixes.

- Search: `git grep -n -e pairing -e answer_bytes -e processing_match_provisional` over the four changes → this change's `design.md:51,56,57,66,131,153,163`, `tasks.md:50,51`. `design.md:56,57,131` and `tasks.md:51` hold the guard and now check the decision; `design.md:66` (provenance) names the new columns; `153` (commit test) still holds and gains the mismatch case; `51,163` and `tasks.md:50` (grants, migration) are unchanged.
- Search in `intake-server/src`: `grep -n "answerBytes\|insert(processingMatchAnswers)"` in `processing/match/answers.ts` → `recordAnswer` only, which writes `decision`, `part_pk` and `text` as canonical JSON, the shape the trigger decodes. `processing_match_outcome.target_part_pk` (`processing/match/schema.ts`) is the outcome column the trigger compares.
- Siblings: the operator's `applyAnswers` inserts no provisional row and runs as the API role, so neither trigger touches it; BI-051's reply inserts no answer.
- Search: `git grep -n -e ambiguous` → `design.md:37`, `spec.md:75`, the two readers of BI-049's level facts here; both now name `unresolved`.
- Set and clear: the provisional row gains two columns, set once at insert and never cleared; the triggers read them only in the same transaction.

### Round 4 (2026-12-11, gpt-6.2-sol on 9058cb38)

The review covered all four changes and found 8 blocking findings and one non-blocking one; see [`bi-048-match-with-examine`'s notes](../bi-048-match-with-examine/notes.md#plan-review) for the others, Claude's decision to fold findings into their owning tasks, and the review bar for round 5. This change's:

- **Finding 6 (blocking): the guard checked the answer but not the outcome that drives the stages.** Verified: the agent writer gains `INSERT` on `processing_match_outcome`, and the outcome's own `basis.decision` and modes, in `outcome_bytes`, drive downstream work (`processing/match/settle.ts:247–270`, `recordOutcome`; `answers.ts:458–483`, `settleAnswer`), while the deferred check compared only `target_part_pk`. Folded: the guard covers agent-written outcomes too: an outcome row the agent writer inserts needs a provisional row in the transaction, and its lot, question, revision, decision, target Part and permitted modes agree with the provisional authority (design, "Outcome rows too", state table, verification). Task 1 states the requirement, leaves how the guard derives the permitted modes to the delivery PR, and names the production-role commit tests for an unpaired outcome and a paired outcome with different modes in `tests/functional/pg/processing/match-provisional.test.ts`.

**Pre-review impact check.** Line numbers are at 9058cb38, before the fixes.

- Search: `git grep -n -e target_part_pk -e outcome_bytes` over the four changes → only this change's `design.md:57`, the deferred check, now followed by the outcome bullet; the state table's provisional row and task 1's scope and tests now name the outcome check.
- Sibling call sites, in `intake-server/src`: `grep -rn "insert(processingMatchOutcomes)"` → `processing/match/settle.ts:259` (`recordOutcome`) only, which every outcome path calls, so one guard on the table covers the provisional entry; the operator's path runs as the API role (`processing/grants.ts:35`), which the guard doesn't touch. BI-051's reply inserts no outcome.
- Ordering: the outcome row is inserted after the provisional row in the same transaction, and the outcome check is deferred to commit like the answer check, so it sees both.
- Set and clear: no new stored field; the provisional row's existing `decision` and `part_pk` are the authority the outcome is compared with, set once at insert.

### Round 5 (2026-12-11, gpt-6.2-sol on 92200ab2), final

The review covered all four changes and found 5 blocking findings and two non-blocking ones; see [`bi-048-match-with-examine`'s notes](../bi-048-match-with-examine/notes.md#plan-review) for the others. Finding 4 is this change's.

- **Finding 4 (blocking): the eligibility rule refused the zero-row read the success scenario needs.** Verified: the spec's "Provisional add stock needs clear stock and levels" said an empty batch-code read can't make an answer eligible, while "A provisional answer starts the lot's work" succeeds when no stock carries the lot's code, which a complete lookup returns as zero rows (`processing/match/search.ts`, the batch-code stock read through `everyRow`). Fixed:
  - spec: the empty-read sentence is removed from "Provisional add stock needs clear stock and levels", and a new requirement, "Only a complete batch-code lookup clears the lot's code" (separate because strict validation flags requirement text over 500 characters), says a lot with no batch code, or a lookup that wasn't read, failed or couldn't be proved complete, is ineligible, while a lookup proved complete with no stock counts as none carrying the code; its scenarios "No batch code, or a batch-code lookup that failed" and "A complete lookup with no stock" test each side;
  - design, condition (b): the same distinction, naming the lookup;
  - task 1's PG tests: refused for no batch code and for a lookup failing in transport or not proved complete; accepted for a complete lookup with zero rows.

**Pre-review impact check.** Line numbers are at 92200ab2, before the fixes.

- Search: `grep -rn -e "batch code" -e "batch-code"` over the four changes (notes excluded) → this change's `design.md:35`, `proposal.md:5`, `specs/processing-match/spec.md:75,77,79,85`; `bi-049-match-outcome-levels/design.md:63,69`, `proposal.md:5,9,26,27,43,64`, `specs/processing-match/spec.md:17,25,27`; `bi-048-match-with-examine/design.md:31`, `proposal.md:9`. `design.md:35` and `spec.md:75` were the only eligibility statements; both now carry the rule. `spec.md:77,79,85` are the stock scenarios, unchanged. BI-049's matches are about stock without a batch code (the uncoded stock fact), whose `unknown` already refuses; BI-048's describe advice's stock facts.
- Readers: only the provisional check reads the batch-code result for eligibility; the question's stock list is unchanged.
- Set and clear: no stored field changes.

These fixes were not reviewed again: the plan reached its five-round limit with round 5, so they stand as written and each delivery PR's own review checks them against its code.

## Open items

- PM-4 and PM-7 await Mitch before the first delivery PR ([design, Risks and open decisions](design.md#risks-and-open-decisions)).
- Task 1 decides how the database guard derives an outcome's permitted modes (round 4, finding 6) and records it here.
