# Implementation notes

- **2027-01-03T01:28+11:00** (1.1) Decision: a round nobody queued is said before the changes an earlier one left out. The list already promised to say it, and nothing of that round has been sent yet.
- **2027-01-03T01:28+11:00** (1.4) The list's cost was measured by its queries on a batch whose lot InvenTree refused each round: 96 with no round, 200 with one, then about 100 for each more. Times varied too much on a busy computer to compare.
- **2027-01-03T01:56+11:00** (PR-A, review round 1 by Claude Opus 5.6 on `b80ba514b`) One blocking finding and two smaller ones, all fixed:
  - Pre-existing in the code, Introduced in the spec, blocking: "Processing" hid what a round needs, while the new text promised to say it. A round that stopped now comes before Processing. One that waits to be queued still comes after it, as the main spec says.
  - Introduced, Minor: three kept scenarios spoke only of the last round. They now say that the others need nobody.
  - Introduced, Nitpick: the page comparison didn't check which need is named. It does now.
- **2027-01-03T01:56+11:00** (PR-A) Impact check before round 2: `BatchState` is read by the row and by Continue, and Continue uses it only when there is no workflow. The row's stage line doesn't depend on the pill.

## Open items

None.
