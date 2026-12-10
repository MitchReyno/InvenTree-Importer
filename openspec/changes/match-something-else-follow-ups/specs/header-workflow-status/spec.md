# Capability delta

## ADDED Requirements

### Requirement: Follow-ups in the activity popover

For a `/7` lot waiting on Examine's follow-up to Something else, this requirement replaces the generic hold wording of "Stage rows in workflow details". Examine's row, which owns the lot's Match, SHALL say the lot waits for Examine's follow-up and SHALL NOT count it as waiting for you. Research and Images, the queued successor rows, SHALL show it as Queued, held for Examine's follow-up, not held for a match choice.

#### Scenario: Held for Examine's follow-up

- **GIVEN** the operator answered Something else on packet B, and Examine hasn't picked it up
- **WHEN** the popover renders
- **THEN** Examine's row says 1 lot waits for Examine's follow-up, Research and Images read Queued with "1 lot held for Examine's follow-up", and nothing says Waiting for you for packet B

### Requirement: Examine's follow-up question in the activity popover

While a question Examine asked about a follow-up is open, Examine's row SHALL count the lot as waiting for you, and Research and Images SHALL still show it as held for Examine's follow-up.

#### Scenario: Examine asks about the follow-up

- **GIVEN** Examine's follow-up on packet B asked the operator a question
- **WHEN** the popover renders
- **THEN** Examine's row reads Waiting for you for that question, and Research and Images still say packet B is held for Examine's follow-up
