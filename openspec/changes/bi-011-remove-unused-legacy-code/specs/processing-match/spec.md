## MODIFIED Requirements

### Requirement: Approval checks the latest search

A preparation SHALL record each selected `/7` lot's validation search generation. Approval SHALL refuse it when a newer search for a lot has been requested, settled or not, when the validation read failed, or when a selected lot has no recorded successful validation. An approval that already committed SHALL replay unchanged.

#### Scenario: Check again before approval

- **GIVEN** a prepared batch whose lot passed validation
- **WHEN** the operator asks Match to check that lot again and approves before the search settles
- **THEN** approval is refused until a new validation passes.

#### Scenario: Evidence-free batch prepared before activation

- **GIVEN** a preparation of an evidence-free batch whose selected lot has no recorded successful validation
- **WHEN** the operator approves that preparation
- **THEN** approval is refused, and a fresh preparation after Match is accepted.
