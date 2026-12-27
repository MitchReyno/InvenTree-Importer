## ADDED Requirements

### Requirement: Apply stock notes as their own record

Under `bench-effects-plan/5`, a stock line's notes SHALL be created as one note record on the stock item the run made, after that item is confirmed. The stock create itself SHALL carry no notes. The note SHALL be confirmed only when InvenTree's reply, or a later read of the item's notes, shows the approved text exactly, on that item. A note whose create got no usable reply SHALL stay unknown until such a read settles it, and MUST NOT be sent again by itself.

#### Scenario: Notes saved with the stock

- **GIVEN** an approved stock line with notes
- **WHEN** the run applies it
- **THEN** the stock item is created without notes, one note with the approved text is created on it, and Changes shows both as applied.

#### Scenario: Reply to the note lost

- **GIVEN** a note create whose reply is lost after InvenTree saved it
- **WHEN** the operator checks the run
- **THEN** a read of the item's notes finds the approved text, the note is confirmed, and InvenTree holds one note.

#### Scenario: Line without notes

- **GIVEN** an approved stock line with no notes
- **WHEN** the run applies it
- **THEN** no note request is sent.

## MODIFIED Requirements

### Requirement: Apply one committed intent per actual request

Each of a run's target requests, including precondition reads, verification reads and transfers, SHALL have its own committed request intent before it is sent. On a designated server, the server version read and the writer's identity read that the runner sends before it claims a dispatch aren't among the run's requests: they change nothing, and need no writer claim, activation or intent. The transport SHALL make exactly one HTTP request per intent, with no implicit retry, redirect following or connection reuse, and with five-second transport and body deadlines. Record responses SHALL be bounded at 64 KiB; attachment downloads are bounded at the 20 MiB media maximum plus an 8 KiB frame.

#### Scenario: HTTP 421

- **GIVEN** a target that answers a create with HTTP 421
- **WHEN** one authorized create is sent
- **THEN** exactly one POST reaches the target.

#### Scenario: Lost intent acknowledgement

- **GIVEN** a stock intent whose COMMIT acknowledgement is lost
- **WHEN** apply continues
- **THEN** zero POSTs are sent and the operation is unknown.
