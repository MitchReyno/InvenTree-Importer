## MODIFIED Requirements

### Requirement: Need-you panel

The batch header SHALL show a "N need you" pill that opens a panel listing every open item in the batch, grouped by the owning tab:

- questions;
- problems agents flagged;
- lots changed since review;
- record decisions;
- failed or uncertain results.

Each item SHALL link to its owning screen. The panel SHALL be keyboard operable and dismiss with Escape, returning focus to the pill.

#### Scenario: Open an item

- **GIVEN** the panel lists a failed attachment
- **WHEN** the operator selects it
- **THEN** Changes › Added opens with that record focused.
