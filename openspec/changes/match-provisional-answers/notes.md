# Implementation notes

Planned; no delivery PR has started.

## Changes to the plan

### Split from `match-with-examine` (2026-12-11)

Mitch decided on 2026-12-11 to split "Match with Examine" into four changes, so each is planned and reviewed on its own. This change holds the provisional answers part. See [`match-with-examine`'s notes](../match-with-examine/notes.md#changes-to-the-plan) for the whole split.

| Task here | Task in `match-with-examine` before the split |
| --- | --- |
| 1. Provisional answers | 4 |
| 2. Confirm before approval | 5 |
| 3. Sequence test: advice, provisional answers, Change and Confirm | 7 |
| 4. Live VM check of a provisional answer | The provisional part of 10 |
| 5. Sync specs and archive | 11 (this change's share) |

- Old PR-C became PR-A, and the provisional part of old PR-E became PR-E.
- PM-4 and PM-7 moved here with their recommendations and alternatives unchanged.
- `match-with-examine` modifies "Match questions are pinned" for advice. So that no two of the Match changes modify the same requirement, this change states a provisional answer's pinning in its added requirement "Provisional answers within the app's checks", with the equivalent-search scenario moved there.
- The activity popover requirement was split: this change keeps the provisional answer half; `match-something-else-follow-ups` keeps the follow-up half.

## Unexpected challenges

None yet.

## Decisions made during implementation

None yet.

## Plan review

Rounds 1 and 2 of the combined plan, in [`match-with-examine`'s notes](../match-with-examine/notes.md#plan-review), shaped this part: the approval gate on a shared helper and the missing transition contract (round 1), and the immutable confirmation record, one transaction for the provisional answer and New Part deferred as PM-7 (round 2, findings 1, 2 and 6).

### Round 1 (2026-12-11, gpt-6.2-sol on 67a86064)

The review covered all four changes; see [`match-with-examine`'s notes](../match-with-examine/notes.md#plan-review) for the round's other findings. This change's:

- **Finding 4 (blocking): moving locks couldn't let `match_advice` reuse `applyAnswers`.** Confirmed: the write tool holds a `LockedCapture` snapshot (`withSession`, `agents/tools/handlers.ts`), rebinding needs `OperatorCommandScope`'s mutation methods (`capture/repository.ts`), and `grantAgentWriter` (`processing/grants.ts`) has no insert on answer or outcome rows. Fixed: the decision logic is shared, with two narrow entries. `applyAnswers` keeps the operator's lock and scope; `provisionalBindAndSettle` takes a `ProvisionalBindPort` from the tool's locked Capture that can only relink the one lot to the decided Part's subject and commit one command. `grantAgentWriter` gains only the answer, outcome and provisional inserts and the bind's missing Capture columns, and a database guard keyed on `intake_agent_writer_marker` refuses an agent-writer answer without a provisional row. A PG test runs the full rebinding transaction as the provisioned agent writer role.
- **Finding 5 (blocking), this change's part.** Fixed: task 3 extends BI-048's base generator, with Review events in the gaps between the lead's separate tool calls rather than inside one locked call. The scenario tests stay.
- **Finding 8, this change's part.** This change's design said BI-051 would later turn its popover requirement into a modified block. Fixed: both changes keep distinct added requirements (design, Risks).

**Pre-review impact check.** Line numbers are at 67a86064, before the fixes.

- Search: `grep -rn "applyAnswers\|locking moved\|answer core"` over the four changes → this change's `proposal.md:58`, `design.md:39,50,107`, `tasks.md:9,48`, and `match-with-examine/notes.md:58` (combined round-2 history, left as history). All of this change's now describe the shared logic and two entries.
- Search in `intake-server/src`: `grep -n "OperatorCommandScope\|lockCaptureForOperatorCommand"` in `processing/match/answers.ts` → the import, `bindTarget` and `applyAnswers`: the only operator-scope users the split touches. `grep -n "processing_match_answer" processing/grants.ts` → the API grant only; the agent writer has none today.
- Siblings: `match-something-else-follow-ups`' reply reopens an operator-only question. It inserts question rows and updates Match rows, which the agent writer may already do (`grantAgentWriter`), and inserts no answer, so the database guard doesn't touch it.
- Ordering: the provisional entry runs after every advice check under the same locks, and the operator's entry is unchanged, so the transitions table needs no new row.

## Open items

- PM-4 and PM-7 await Mitch before the first delivery PR ([design, Risks and open decisions](design.md#risks-and-open-decisions)).
