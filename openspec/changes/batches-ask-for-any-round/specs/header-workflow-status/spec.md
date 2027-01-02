## MODIFIED Requirements

### Requirement: The Batches page counts every question

The Batches page's count of questions for a batch, and Continue's, SHALL cover each open question an agent asked, each open match question and each field asked about, as the batch's own page lists them. An archived batch takes no answer to a match or field question, so it SHALL count neither. In the list, a batch whose saved records can be read SHALL say the first of these that holds:

1. a round of it needs recovery, or has a result that isn't known;
2. a round of it left changes out that the operator can still do something about;
3. it has Processing jobs queued or running;
4. it has an open question, and no lot yet or a lot still to approve;
5. it has no lot;
6. a round of it waits to be queued;
7. InvenTree is being worked in for its last round;
8. how far its lots have got, or that it is complete.

#### Scenario: Only a match question

- **GIVEN** a batch with no agent at work, whose only open question is which match to use for a lot
- **WHEN** the Batches page is opened
- **THEN** the batch says "1 need you".

#### Scenario: A question left on a finished batch

- **GIVEN** a batch whose every lot is approved, whose last round completed and whose other rounds need nobody, with a field question left open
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

#### Scenario: One round stopped and the next not queued

- **GIVEN** a batch whose first round left changes out that the operator can still do something about, whose second round is approved and nobody has queued it, and with Research running for another lot
- **WHEN** the Batches page is opened
- **THEN** the batch says some changes weren't made. Once nobody is needed for those it says Processing, and once Research ends that it waits to be queued.
