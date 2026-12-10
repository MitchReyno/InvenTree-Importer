# Implementation notes

Planned; no delivery PR has started.

## Changes to the plan

### Split from `match-with-examine` (2026-12-11)

Mitch decided on 2026-12-11 to split "Match with Examine" into four changes, so each is planned and reviewed on its own. This change holds the outcome levels part. See [`match-with-examine`'s notes](../match-with-examine/notes.md#changes-to-the-plan) for the whole split.

| Task here | Task in `match-with-examine` before the split |
| --- | --- |
| 1. Level reads on the outcome and stock without a code | 8 |
| 2. Validation and apply for levels under an existing Part | 9 |
| 3. Sync specs and archive | 11 (this change's share) |

- Old PR-B became PR-A. This part has no agent path, so it has no live VM check.
- PM-3 and PM-8 moved here with their recommendations and alternatives unchanged.

## Unexpected challenges

None yet.

## Decisions made during implementation

None yet.

## Plan review

No review round has run on this change since the split. Rounds 1 and 2 of the combined plan, in [`match-with-examine`'s notes](../match-with-examine/notes.md#plan-review), shaped this part: level reads that couldn't settle levels and new apply writes without contracts (round 1), and a capped stock page, level facts outside the covered fingerprint and frozen apply authority (round 2, findings 5, 7 and 8).

## Open items

- PM-3 and PM-8 await Mitch before the first delivery PR ([design, Risks and open decisions](design.md#risks-and-open-decisions)).
