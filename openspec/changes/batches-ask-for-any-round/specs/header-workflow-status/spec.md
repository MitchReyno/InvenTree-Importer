## MODIFIED Requirements

### Requirement: The Batches page counts every question

The Batches page's count of questions for a batch, and Continue's, SHALL cover each open question an agent asked, each open match question and each field asked about, as the batch's own page lists them. An archived batch takes no answer to a match or field question, so it SHALL count neither. In the list, a batch whose lots are all approved, or with any round that needs recovery, or, while no round waits to be queued, with one that left changes out that the operator can still do something about, SHALL say so rather than that it needs an answer. What a round needs SHALL be said before Processing, except that it waits to be queued. A batch whose last round nobody has queued SHALL never say that InvenTree is being worked in. It SHALL say it waits to be queued, unless it has Processing jobs queued or running, an open question and a lot still to approve, or an earlier round that needs recovery, which it says first. That a round waits to be queued SHALL be said before the changes an earlier one left out.

#### Scenario: Only a match question

- **GIVEN** a batch with no agent at work, whose only open question is which match to use for a lot
- **WHEN** the Batches page is opened
- **THEN** the batch says "1 need you".

#### Scenario: A question left on a finished batch

- **GIVEN** a batch whose every lot is approved whose last round completed and whose other rounds need nobody, with a field question left open
- **WHEN** the Batches page is opened
- **THEN** the batch says "Complete".

#### Scenario: Round never queued

- **GIVEN** a batch with no Processing job queued or running and no question open, whose last round is approved and nobody has queued it, and whose other rounds need nobody
- **WHEN** the Batches page is opened
- **THEN** the batch says "Waiting to be queued".

#### Scenario: Nothing left to do about a round

- **GIVEN** a batch whose every lot is approved, whose last round left out only a record the operator kept as it was found, and whose other rounds need nobody
- **WHEN** the Batches page is opened
- **THEN** the batch says "Approved", and not that it needs recovery or is complete.

#### Scenario: Agents at work after a round stopped

- **GIVEN** a batch whose round left changes out that the operator can still do something about, with Research running for its other lots
- **WHEN** the Batches page is opened
- **THEN** the batch says some changes weren't made, and its row still says what Research is doing.
