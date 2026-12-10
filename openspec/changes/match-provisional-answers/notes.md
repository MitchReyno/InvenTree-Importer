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

No review round has run on this change since the split. Rounds 1 and 2 of the combined plan, in [`match-with-examine`'s notes](../match-with-examine/notes.md#plan-review), shaped this part: the approval gate on a shared helper and the missing transition contract (round 1), and the immutable confirmation record, one transaction for the provisional answer and New Part deferred as PM-7 (round 2, findings 1, 2 and 6).

## Open items

- PM-4 and PM-7 await Mitch before the first delivery PR ([design, Risks and open decisions](design.md#risks-and-open-decisions)).
