# Capability delta

## ADDED Requirements

### Requirement: A waiting settings draft stays at its own save's revision

When a save in the settings panel is confirmed by an exact retry, a draft waiting behind it SHALL be sent at the revision that save made, not at any later revision the answer shows, so it never overwrites a change made in between.

#### Scenario: Another change between a save and its retry

- **GIVEN** instructions whose save was applied but not confirmed, a changed title waiting behind them, and a change saved elsewhere since
- **WHEN** the operator retries the instructions
- **THEN** the title is sent at the revision the instructions made, and is refused as a conflict instead of overwriting the other change
