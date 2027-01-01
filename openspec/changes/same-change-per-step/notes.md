# Implementation notes

PR-A delivers #1717 and the rest of #1505. PR-Z archives the change.

## Decisions made during implementation

- **2027-01-01T23:47+11:00, task 1, scope and bar:** the scope is when a round asks about a step it never made, and which lots Added names for it, for these events: confirm, clear, replace, move to another Part, split, merge, exclude, include, a later round and an order left as it is. Non-goals are in the proposal. A finding blocks when an operator can reach it in normal use and a round that needs someone goes quiet, a step nobody wants asks with no way to end it that the design doesn't list, or two places disagree about the same step.

- **2027-01-01T23:47+11:00, task 1, an order left as it is:** the first rule let any step on such an order end with its lots, and the test of a real run showed that completing the order still asked, because only the step that was left carries the answer. Issuing and completing now don't count as going on the order. Its note does, because leaving the order says nothing of it.

- **2027-01-01T23:47+11:00, task 1, "InvenTree had one already" dropped:** an early draft ended such a step by itself. What InvenTree has may not be what the operator chose, so they clear the choice instead.

- **2027-01-01T23:47+11:00, task 1, the guidelines were read late:** part of this work was written before the guidelines were reread in that session. They were then read in full and the work checked against them. That found the missing notes and one sentence in the design that was wider than the code.

## Before review round 1, impact and adversarial pass

- **2027-01-01T23:47+11:00, readers:** `git grep -nE "needs_nobody|prepared_again|wanted_by|lotsOf\(|openLots\("` over the three packages. `roundNeed` (contracts), `wayOn`, `wayOnNow` and `fixPlace` (Added) read them, and attention and the header read `roundNeed`. None works out a step's lots for itself any more.
- **2027-01-01T23:47+11:00, siblings:** every kind of step has a row in `same-change.test.ts` and `wanted-by.service.test.ts`, which don't compile with one missing. `released-kinds` checks each against a real batch.
- **2027-01-01T23:47+11:00, order:** the seeded sequence now clears a change and chooses it again between rounds, and between a round's settling and the next approval.
- **2027-01-01T23:47+11:00, tried:** the same value as a fill and as a change; `1%` against `1 %`; two lots with two values, two company numbers and two images; a supplier part on another manufacturer part; a value chosen again after the later round was approved; a lot with no Part; a company drafted only for a cleared part; a split lot, a split of a split and a merged lot; each file cleared while a round holds its lot, which the media commands allow.
- **2027-01-01T23:47+11:00, found and fixed:** the order's completion, above. A lot with no Part for now counted as having declined, so a round went quiet when a Match answer was reset.

## Remaining limits

The design lists them under risks. #1702 owns saying that a step was done by hand.
