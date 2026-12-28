## ADDED Requirements

### Requirement: Apply stock notes as their own record

Under `bench-effects-plan/5`, a stock line's notes SHALL be created as one titled note record on the stock item the run made, after that item is confirmed. The stock create itself SHALL carry no notes. The note SHALL show the approved text in InvenTree with its characters, lines and paragraphs kept, and SHALL be confirmed only when the reply, or a read of the note the operator names after a lost reply, shows a note on that item with the title and content that were sent.

#### Scenario: Notes saved with the stock

- **GIVEN** an approved stock line with the notes `Quantity is approximate.`, a blank line and `Leads < 5 mm & bent`
- **WHEN** the run applies it
- **THEN** the stock item is created without notes, one note on it shows those two paragraphs with the same characters, and Changes shows both as applied.

#### Scenario: Line without notes

- **GIVEN** an approved stock line with no notes
- **WHEN** the run applies it
- **THEN** no note request is sent.

### Requirement: Refused and lost stock notes settle as other creates do

A refused or lost stock note SHALL settle as other refused and lost creates do. It MUST NOT be sent again by itself, or be adopted by searching the item's notes. The stock item it belongs to SHALL keep its own result.

#### Scenario: Reply to the note lost

- **GIVEN** a note create whose reply is lost after InvenTree saved it
- **WHEN** the operator answers that they found it, with the note's ID
- **THEN** the note is read, matches what was sent and is confirmed, and InvenTree holds one note.

#### Scenario: Note never arrived

- **GIVEN** a note create that never reached InvenTree and got no reply
- **WHEN** the operator answers that nothing was made
- **THEN** the note settles as not made and is never sent again, and the stock item stays applied.

#### Scenario: Note refused

- **GIVEN** a note create that InvenTree answers with a 400 naming a field
- **WHEN** the run continues
- **THEN** the note settles as refused and names that field, and the stock item stays applied.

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
