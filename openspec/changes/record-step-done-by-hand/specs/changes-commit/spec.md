# Changes commit delta

## ADDED Requirements

### Requirement: Answering a step to do by hand

Added SHALL let the operator answer a step that its finished round certainly never made and no round can send, while it still asks and the record it goes on is known: "Done in InvenTree", unless that record was deleted, or "Nothing to do". The round SHALL then not ask for that step, whatever else makes it ask, an order left as it was included. Added SHALL say who answered and when, still say that the round didn't make it, and offer to take the answer back.

#### Scenario: Note added by hand

- **GIVEN** a round that added a stock item whose note InvenTree refused, and nothing else to do
- **WHEN** the operator answers "Done in InvenTree"
- **THEN** the round stops asking, still says InvenTree refused the note, and says when the operator said it was done.

#### Scenario: Item deleted

- **GIVEN** a stock item deleted in InvenTree before its note was sent
- **WHEN** Added renders
- **THEN** it offers "Nothing to do" and not "Done in InvenTree".

#### Scenario: Order line or order not placed

- **GIVEN** an order line that InvenTree refused, or an order that couldn't be placed, which no round can send again
- **WHEN** Added renders
- **THEN** it offers "Nothing to do" and not "Done in InvenTree".

#### Scenario: Result not known

- **GIVEN** a step whose result isn't known, or a round that can still be recovered
- **WHEN** Added renders, or an answer is sent for the step
- **THEN** no answer is offered, and the one sent is refused.

#### Scenario: Taken back

- **GIVEN** an answered step
- **WHEN** the operator takes the answer back
- **THEN** the round asks for the step again and the answer is offered again.

### Requirement: What an answer given by hand covers

An answer SHALL cover only that step of that round. It SHALL NOT count once a later round took the step up, while a round can send it again, or once a lot that wants it confirmed its value or company part again. It SHALL NOT hide an unknown result, something to recover, or any other step, and SHALL NOT change what a round prepares or writes.

#### Scenario: Another step of the round

- **GIVEN** a round whose note and tags were both refused
- **WHEN** the operator answers the note
- **THEN** the round goes on asking for the tags.

#### Scenario: Chosen again

- **GIVEN** an answered value change
- **WHEN** the operator confirms the same value again in Records and no round can send it
- **THEN** the round asks again.

#### Scenario: Can be sent again

- **GIVEN** an answered step whose lot is then released
- **WHEN** a round can send the step again
- **THEN** the round asks, and Added says to prepare again and shows no answer.

#### Scenario: Taken up later

- **GIVEN** an answered step
- **WHEN** a later round is approved to make the same change and InvenTree refuses it
- **THEN** the first round says it was prepared again, and the later one asks.
