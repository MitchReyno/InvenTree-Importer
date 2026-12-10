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

No review round has run on this change since the split. Rounds 1 and 2 of the combined plan, in [`match-with-examine`'s notes](../match-with-examine/notes.md#plan-review), shaped this part: Research-owned Something else routed to a lead that can't run and follow-up state without an identity (round 1), and one follow-up context check for reply and `ask`, with every end path listed (round 2, finding 9).

## Open items

- PM-1 and PM-5 await Mitch before the first delivery PR ([design, Risks and open decisions](design.md#risks-and-open-decisions)).
