# Capability delta

## ADDED Requirements

### Requirement: Provisional answers and follow-ups in the activity popover

A Match batch's stage rows SHALL count a provisional answer as settled: it adds no Waiting for you and holds no stage. A lot waiting on its stage agent's follow-up to Something else SHALL hold Research and Images as Queued, and the owning row SHALL say which agent it waits for.

#### Scenario: A provisional answer is matched

- **GIVEN** a Match batch where Examine answered packet B provisionally
- **WHEN** the popover renders
- **THEN** Examine counts packet B as past it, and neither Research nor Images says it is held for packet B

#### Scenario: Held for Examine's follow-up

- **GIVEN** the operator answered Something else on packet B, and Examine hasn't picked it up
- **WHEN** the popover renders
- **THEN** Research reads Queued with "1 lot held for Examine's follow-up", and nothing says Waiting for you for packet B
