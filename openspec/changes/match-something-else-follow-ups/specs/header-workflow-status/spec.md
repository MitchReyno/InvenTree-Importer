# Capability delta

## ADDED Requirements

### Requirement: Follow-ups in the activity popover

For a `/7` lot with an open follow-up to Something else and no open question Examine asked for it, this replaces the generic hold wording of "Stage rows in workflow details". Examine's row SHALL say the lot waits for Examine's follow-up, not waiting for you. Research and Images SHALL show it as Queued, held for Examine's follow-up, not for a match choice; one that has already finished the lot SHALL NOT count it as held.

#### Scenario: Held for Examine's follow-up

- **GIVEN** the operator answered Something else on packet B, and Examine hasn't picked it up
- **WHEN** the popover renders
- **THEN** Examine's row says 1 lot waits for Examine's follow-up, Research and Images read Queued with "1 lot held for Examine's follow-up", and nothing says Waiting for you for packet B

#### Scenario: Images already finished the lot

- **GIVEN** packet B's Images finished before the operator used Change and then answered Something else, and Examine hasn't picked up the follow-up
- **WHEN** the popover renders
- **THEN** Research says packet B is held for Examine's follow-up, and Images doesn't count packet B as held

### Requirement: Examine's follow-up question in the activity popover

While any question Examine asked for a lot's open follow-up is open, Examine's row SHALL count the lot once as waiting for you, however many such questions are open and in whatever order the operator answers them, and SHALL NOT also say it waits for Examine's follow-up. Research and Images SHALL still show it as held for Examine's follow-up, except a successor stage that has already finished the lot.

#### Scenario: Examine asks about the follow-up

- **GIVEN** Examine's follow-up on packet B asked the operator a question, and the question is open
- **WHEN** the popover renders
- **THEN** Examine's row reads Waiting for you for that question and doesn't say packet B waits for Examine's follow-up, and Research and Images still say packet B is held for Examine's follow-up

#### Scenario: Two questions answered out of order

- **GIVEN** Examine's follow-up on packet B asked the operator two questions, and both are open
- **WHEN** the operator answers the second question first
- **THEN** Examine's row still reads Waiting for you for packet B, once, until the first question is answered too, and then says packet B waits for Examine's follow-up
