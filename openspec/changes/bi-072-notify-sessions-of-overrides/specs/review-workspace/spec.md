## ADDED Requirements

### Requirement: Review shows what sessions flagged

Review SHALL show each open flag on its lot, with the raising stage, its fields and its text. A problem SHALL offer Resolve, which needs a reason, and a suggestion SHALL offer Dismiss. Resolved, dismissed and withdrawn flags SHALL no longer be shown as open.

#### Scenario: Resolving a problem

- **GIVEN** an open problem flagged by Research on lot A
- **WHEN** the operator resolves it with the reason "reel of 500 is fine, extra goes to stock"
- **THEN** the problem is no longer open, and lot A's approval is no longer blocked by it

#### Scenario: Resolve without a reason

- **GIVEN** the same problem
- **WHEN** the operator tries to resolve it with an empty reason
- **THEN** Resolve stays unavailable
