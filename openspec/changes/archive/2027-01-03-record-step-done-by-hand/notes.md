# Implementation notes

- **2027-01-02T23:15+11:00** (1.3) Departure: an answer doesn't count while a round can send the step again. The plan had it count until a later round took the step up, which would have hidden "prepare again" behind an old answer. Design and spec updated.
- **2027-01-02T23:15+11:00** (1.3) Decision: an issue or completion of an order that the operator left as it was can be answered, although it was sent. It can only be left after a check found the order unchanged. Every other step that was sent and then stopped stays out, since its lost request may still land.
- **2027-01-02T23:15+11:00** (1.3) The command is in its own file, `record-by-hand.service.ts`. It reads the round's snapshot, and the snapshot reads the answers, so one file for both would be a cycle.
- **2027-01-02T23:15+11:00** (1.3) An answer is dated by the statement's own clock, since it may have waited for the round's lock. A confirmation is dated by the start of its transaction, so the two can be ordered wrongly within milliseconds. Accepted, and listed in the design's risks.
- **2027-01-02T23:15+11:00** (1.5) Once answered, a step keeps its link to the record in InvenTree and loses its advice, so the operator can look at what they did.
- **2027-01-02T23:15+11:00** (1.5) The browser fixture for a round on an existing Part now carries the answers, as the server sends them.
- **2027-01-02T23:40+11:00** (PR-A, review round 1 by Claude Opus 5.6 on `9811493bd`) Nothing blocking, four smaller findings, all fixed:
  - Pre-existing, Medium: a step with no known record, such as a new manufacturer InvenTree refused, took no answer, so the round could still ask for ever. This is the fault #1702 describes, so it is fixed here: it takes "Nothing to do" once no lot that wants it can go into a round. Design, spec and tests updated.
  - Introduced, Low: two main requirements contradicted the new one. Both are now modified.
  - Introduced, Low: no test answered a step of an archived batch. Added.
  - Introduced, Nitpick: the design gave too wide a reason for not offering "Done in InvenTree". Narrowed.
- **2027-01-02T23:40+11:00** (PR-A) Impact check before round 2: `handRecords` is read only by the round's snapshot, and `preparedAgain` also by its own tests. A lot's stock is never offered, because its lot is open, excluded or in a later round; the random-order test now checks that. A new location, order or category follows the same rule as the manufacturer. Steps that wait on stock that was never made still take no answer, since their lot answers for them.
- **2027-01-03T00:03+11:00** (PR-A, review round 2 by Claude Opus 5.6 on `fd4d53e70`) One blocking finding and two Low ones, all pre-existing:
  - Medium, blocking: a step two lots share, such as completing their order, took no answer once the lot still to be added was excluded. `may_prepare_again` counts excluded lots. Fixed: only a lot that isn't excluded holds an answer back.
  - Low: the same in an archived batch. Left, and listed in the design's risks, because the batch can be brought back.
  - Low: a split lot's half may still send a step that takes an answer (#1874). Listed in the design's risks.
- **2027-01-03T00:03+11:00** (PR-A) Rounds 1 and 2 both found a step that still asks and that nobody can answer. The shared rule is now in the design, and the random-order test checks it after every step: each step a finished round asks for has a lot that can go in, or an answer.
- **2027-01-03T00:03+11:00** (PR-A) Impact check before round 3: a photo that waited on stock ruled out by a deleted record still took no answer once a later round added its lot with another photo. Fixed, with a unit test. `goes_on` is now also sent beside `may_prepare_again`. Its readers on the page (`way-on.ts`, `RoundOutcome.tsx`) look at `may_prepare_again` first, so the advice to include the lot again stays. `may_prepare_again` itself is unchanged. Including the lot again makes the answer stop counting.
- **2027-01-03T00:38+11:00** (PR-A, review round 3 by Claude Opus 5.6 on `0e7701c17`) Nothing blocking. Two findings:
  - Pre-existing, Medium: the tags, note and photo behind a barcode link that another barcode stopped still ask, and take no answer. Filed as [#2009](https://github.com/MitchReyno/InvenTree-Importer/issues/2009), because the rule belongs to the executor and claims read it.
  - Introduced, Low: a new record took an answer while half of a split lot could still go in, because `wanted_by` leaves halves out. Fixed, with a regression.
- **2027-01-03T00:38+11:00** (PR-A) Impact check before round 4: whether a lot is waited for is now worked out from every lot that wants the step, as `chosenSince` is. `handRecords` is its only reader.
- **2027-01-03T01:15+11:00** (PR-A, review round 4 by Claude Opus 5.6 on `9bb85ccb9`) Nothing blocking, so that commit was merged unchanged. Two findings:
  - Introduced, Low: an order left as it was takes "Nothing to do" while its lot can still go into a round that issues it. Left, added to [#1951](https://github.com/MitchReyno/InvenTree-Importer/issues/1951) and to the design's risks.
  - Introduced, Nitpick: two object spreads that plain properties would say better. Left.
- **2027-01-03T01:15+11:00** (PR-Z) [#2004](https://github.com/MitchReyno/InvenTree-Importer/pull/2004) merged as `c3c2cd7ec`, with CI's full tiers green on that head.

## Open items

- Introduced: the case added to [#1951](https://github.com/MitchReyno/InvenTree-Importer/issues/1951), above.
- Pre-existing: [#2009](https://github.com/MitchReyno/InvenTree-Importer/issues/2009), a round that asks for ever behind a stopped barcode link.
