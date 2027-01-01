# Capability delta

## ADDED Requirements

### Requirement: Provisional answers in the activity popover

A Match batch's stage rows SHALL count a provisional answer as settled: it adds no Waiting for you and holds no stage.

#### Scenario: A provisional answer is matched

- **GIVEN** a Match batch where Examine answered packet B provisionally as new stock
- **WHEN** the popover renders
- **THEN** Examine counts packet B as past it, and neither Research nor Images says it is held for packet B
