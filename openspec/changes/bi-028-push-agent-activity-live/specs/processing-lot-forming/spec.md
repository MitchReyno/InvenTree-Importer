## ADDED Requirements

### Requirement: Accepting a suggestion names its source

Applying a Processing suggestion (a lot's estimated quantity, or tags for a Part) SHALL name the proposal and its originating subject, a lot or a Part. Under the edit's locks it SHALL be refused unless the proposal is of that batch and subject, the edit targets the right subject, and the proposal still counts: it is not stale, and no newer one of its kind has replaced it. An earlier attempt's proposal SHALL count until then.

#### Scenario: Suggestion since replaced

- **GIVEN** an estimated quantity proposed by attempt A, and a newer estimate published by its replacement, attempt B, while its hint has not reached the browser
- **WHEN** the operator applies the estimate, naming A's proposal
- **THEN** the edit is refused as stale and the lot's quantity is unchanged.

#### Scenario: Evidence removed without a new attempt

- **GIVEN** an estimated quantity whose proposal relies on a photo, and that photo removed without replacing the attempt or changing the Capture revision, with the hint not yet delivered
- **WHEN** the operator applies the estimate
- **THEN** the edit is refused as stale.

#### Scenario: Tags proposed for a Part

- **GIVEN** suggested tags whose proposal subject is Part P
- **WHEN** the operator applies them to P, naming P as the subject
- **THEN** the edit is saved; the same request targeting another Part is refused.

#### Scenario: Tags for a shared Part

- **GIVEN** suggested tags proposed for lot L, which is linked to shared Part P
- **WHEN** the operator applies them to P, naming L
- **THEN** the edit is saved; the same request targeting another Part is refused.

#### Scenario: Suggestion that still counts

- **GIVEN** suggested tags that still count, from the current attempt or an earlier one
- **WHEN** the operator applies them
- **THEN** the edit is saved as before.

#### Scenario: Manual edit

- **GIVEN** the same lot after attempt A was replaced
- **WHEN** the operator types a quantity by hand
- **THEN** it is saved under the existing Capture revision check, with no source check, because manual edits name no source.
