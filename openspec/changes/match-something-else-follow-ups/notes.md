# Implementation notes

Planned; no delivery PR has started.

## Changes to the plan

### Split from `match-with-examine` (2026-12-11)

Mitch decided on 2026-12-11 to split "Match with Examine" into four changes, so each is planned and reviewed on its own. This change holds the Something else follow-ups part. See [`match-with-examine`'s notes](../match-with-examine/notes.md#changes-to-the-plan) for the whole split.

| Task here | Task in `match-with-examine` before the split |
| --- | --- |
| 1. Something else to the Examine lead | 6 |
| 2. Sequence test: follow-ups | 7b |
| 3. Live VM check of a follow-up | The follow-up part of 10 |
| 4. Sync specs and archive | 11 (this change's share) |

- Old PR-D became PR-A, and the follow-up part of old PR-E became PR-E.
- PM-1 and PM-5 moved here with their recommendations and alternatives unchanged.
- Two state-table rows were split: the `follow_up_id` and `reply` columns of `processing_match_advice`, and the `match_follow_up` inbox kind, moved here from `match-with-examine`'s rows. This change's migration adds those columns.
- `match-with-examine` modifies "Match questions are pinned" for advice. So that no two of the Match changes modify the same requirement, this change states a follow-up reply's pinning in its added requirement "When a follow-up ends".
- The activity popover requirement was split: this change keeps the follow-up half; `match-provisional-answers` keeps the provisional answer half.

## Unexpected challenges

None yet.

## Decisions made during implementation

None yet.

## Plan review

Rounds 1 and 2 of the combined plan, in [`match-with-examine`'s notes](../match-with-examine/notes.md#plan-review), shaped this part: Research-owned Something else routed to a lead that can't run and follow-up state without an identity (round 1), and one follow-up context check for reply and `ask`, with every end path listed (round 2, finding 9).

### Round 1 (2026-12-11, gpt-6.2-sol on 67a86064)

The review covered all four changes; see [`match-with-examine`'s notes](../match-with-examine/notes.md#plan-review) for the round's other findings. This change's:

- **Finding 5 (blocking), this change's part.** Fixed: task 2 extends the base generator (BI-048 task 4, as BI-050 extends it) with follow-up events, Review rebinds with the drift sweep held back and lot retirement, in the gaps between the lead's separate tool calls. The scenario tests stay.
- **Finding 6 (blocking): a reply could land between a Review rebind and the drift sweep.** Confirmed: `requestDriftedSearches` (`processing/match/commands.ts`) moves Match's pins only when it runs, and the operator's answer compares the live binding (`answerRefusal`, `processing/match/answers.ts`). Fixed: the follow-up pins the lot's binding, and its context check compares the live Capture binding, identity currentness and lot retirement under the same locks before a reply or ask. Regressions: a rebind with the sweep held back refusing a reply and an ask, and a retired lot refusing both. The rule is the added requirement "Follow-up actions are checked against the lot", with a scenario.
- **Finding 7 (blocking): a linked `ask` wasn't bound to the follow-up's lot.** Confirmed: `ask` accepts a batch-wide subject or another live subject from the lead (`agents/tools/handlers.ts`). Fixed: the subject comes from the locked follow-up, a mismatch is refused with `follow_up_subject_mismatch`, and a returned existing or replacement question is linked only when it is open, about the same lot and from the same lineage. Regressions: wrong-subject asks, a returned question about another lot, a returned replacement about the same lot. The same added requirement states the rule, with a scenario.
- **Finding 8 (blocking): a planned conversion to a modified "Stage rows in workflow details".** Fixed: the conversion is removed from the design and task 1. "Follow-ups in the activity popover" stays a distinct added requirement, now worded as the exception to the generic hold wording, with Examine's owning row and the queued successor rows (Research and Images) stated separately. Strict validation flagged it as too long, so the open-question case became its own added requirement, "Examine's follow-up question in the activity popover".

**Pre-review impact check.** Line numbers are at 67a86064, before the fixes.

- Search: `grep -rn "modified block\|turns its own popover\|Stage rows in workflow details"` over the four changes → this change's `design.md:103`, `tasks.md:50`, `match-provisional-answers/design.md:155`, and the history in `match-with-examine/notes.md`. The three live mentions now keep distinct added requirements; a second run finds only the new wording.
- Search: `grep -rn "follow-up context check\|asked_question_id"` over the four changes → this change's `design.md` (context check, ask, linked ask after the end, projection, state table) and `tasks.md` scope. Each now carries the binding pin and the subject rule; the state table's follow-up row gains `binding`, and `asked_question_id`'s invariant names the lot and lineage.
- Siblings that accept an agent action on a held lot: `match_advice`'s advice path checks `questionAnswerableNow`, which already compares the binding (BI-048); the correction tools carry their own pins and end the follow-up through `requestSearch`. No other path links a question to a follow-up.
- Set and clear: the new `binding` pin is set with the follow-up and never changes; a refusal for drift leaves the follow-up open, and the drift sweep's `requestSearch` ends it, in its own later transaction.

## Open items

- PM-1 and PM-5 await Mitch before the first delivery PR ([design, Risks and open decisions](design.md#risks-and-open-decisions)).
