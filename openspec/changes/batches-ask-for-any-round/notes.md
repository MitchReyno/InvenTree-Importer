# Implementation notes

- **2027-01-03T01:28+11:00** (1.1) Decision: a round nobody queued is said before the changes an earlier one left out. The list already promised to say it, and nothing of that round has been sent yet.
- **2027-01-03T01:28+11:00** (1.4) The list's cost was measured by its queries on a batch whose lot InvenTree refused each round: 96 with no round, 200 with one, then about 100 for each more. Times varied too much on a busy computer to compare.
- **2027-01-03T01:56+11:00** (PR-A, review round 1 by Claude Opus 5.6 on `b80ba514b`) One blocking finding and two smaller ones, all fixed:
  - Pre-existing in the code, Introduced in the spec, blocking: "Processing" hid what a round needs, while the new text promised to say it. A round that stopped now comes before Processing. One that waits to be queued still comes after it, as the main spec says.
  - Introduced, Minor: three kept scenarios spoke only of the last round. They now say that the others need nobody.
  - Introduced, Nitpick: the page comparison didn't check which need is named. It does now.
- **2027-01-03T01:56+11:00** (PR-A) Impact check before round 2: `BatchState` is read by the row and by Continue, and Continue uses it only when there is no workflow. The row's stage line doesn't depend on the pill.
- **2027-01-03T02:19+11:00** (PR-A, review round 2 by Claude Opus 5.6 on `3bffa9cae`) Two blocking findings, both on what the specs say, and two smaller ones:
  - Introduced, blocking: the list's rules on Processing, a round to queue and left-out changes went in a circle, so no code could keep them. Round 1 had found the same place wrong. The first decision above caused it and is reversed: left-out changes come before a round to queue. The spec now gives one numbered order, and a test goes through every mix against it.
  - Introduced in the text, blocking: the spec promised for the whole page what only the list says. It now says the list, and that Continue says nothing of rounds (#2021).
  - Pre-existing, Minor: a batch says it is complete while an earlier round is resumed. Filed as #2022.
  - Introduced, Nitpick: a missing comma.
- **2027-01-03T02:19+11:00** (PR-A) Impact check before round 3: `mostPressingNeed` is read by the inbox alone, whose other user is the round tests' comparison with the header. Attention and the header list each round by itself, so the order changes nothing there.

## Open items

- Pre-existing: #2021, Continue doesn't say that a round needs somebody.
- Pre-existing: #2022, a batch says it is complete while an earlier round of it is resumed.
