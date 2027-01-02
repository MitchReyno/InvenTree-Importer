# Implementation notes

- **2027-01-02T23:15+11:00** (1.3) Departure: an answer doesn't count while a round can send the step again. The plan had it count until a later round took the step up, which would have hidden "prepare again" behind an old answer. Design and spec updated.
- **2027-01-02T23:15+11:00** (1.3) Decision: an issue or completion of an order that the operator left as it was can be answered, although it was sent. It can only be left after a check found the order unchanged. Every other step that was sent and then stopped stays out, since its lost request may still land.
- **2027-01-02T23:15+11:00** (1.3) The command is in its own file, `record-by-hand.service.ts`. It reads the round's snapshot, and the snapshot reads the answers, so one file for both would be a cycle.
- **2027-01-02T23:15+11:00** (1.3) An answer is dated by the statement's own clock, since it may have waited for the round's lock. A confirmation is dated by the start of its transaction, so the two can be ordered wrongly within milliseconds. Accepted, and listed in the design's risks.
- **2027-01-02T23:15+11:00** (1.5) Once answered, a step keeps its link to the record in InvenTree and loses its advice, so the operator can look at what they did.
- **2027-01-02T23:15+11:00** (1.5) The browser fixture for a round on an existing Part now carries the answers, as the server sends them.

## Open items

None.
