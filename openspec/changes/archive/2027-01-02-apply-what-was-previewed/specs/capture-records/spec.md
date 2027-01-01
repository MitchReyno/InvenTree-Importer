# Capture records delta

## ADDED Requirements

### Requirement: A previewed command does what its preview said

Applying a bulk edit, split, merge or move SHALL carry the impact its preview gave. While the batch is still at the revision the command expects, it SHALL be refused with 409 `impact_changed`, writing nothing, when it would by then have any other impact. At another revision it is refused with 412 `revision_conflict` first. An exact retry of an applied command SHALL give its first answer, whatever has changed since.

#### Scenario: Reviewed after the preview

- **GIVEN** a previewed bulk edit of a lot that isn't reviewed
- **WHEN** the lot is marked reviewed and the edit is then applied
- **THEN** it is refused with 409 `impact_changed`, the lot stays reviewed, and a new preview names that review.

#### Scenario: Retry after a later review

- **GIVEN** an applied bulk edit whose reply was lost
- **WHEN** its lot is marked reviewed and the same request is sent again
- **THEN** it gives its first answer and changes nothing.

#### Scenario: Applied without a preview

- **GIVEN** a split that was never previewed
- **WHEN** it is sent to be applied without an impact
- **THEN** it is refused with 400 and nothing changes.
