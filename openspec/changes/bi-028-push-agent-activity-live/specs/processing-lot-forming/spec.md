## ADDED Requirements

### Requirement: Accepting a suggestion names its source

An edit that confirms proposed values, one of them or several at once, SHALL say so. Under the edit's locks, it SHALL be refused, applying nothing, unless Records, worked out again, still offers exactly that change. A proposal that is stale, or that a newer one of its kind has replaced, offers nothing; an earlier attempt's SHALL be offered until then. An edit made by hand SHALL be checked against the Capture revision alone.

#### Scenario: Suggestion since replaced

- **GIVEN** a tag suggested by attempt A, and its replacement, attempt B, publishing suggestions without it, while the hint has not reached the browser
- **WHEN** the operator adds A's tag
- **THEN** the edit is refused as changed and the Part's tags are unchanged.

#### Scenario: Evidence removed without a new attempt

- **GIVEN** a proposed value that relies on a photo, and that photo removed without replacing the attempt or changing the Capture revision, with the hint not yet delivered
- **WHEN** the operator confirms the value
- **THEN** the edit is refused as changed.

#### Scenario: What is proposed can't be read

- **GIVEN** a proposed value on screen, and Records on the server now read without Processing or Match, so that it doesn't offer the value
- **WHEN** the operator confirms it
- **THEN** the edit is refused as unavailable, without saying that the proposal changed. A value Records still offers without them is saved, and damaged stored data is refused as damaged.

#### Scenario: Tags proposed for a Part

- **GIVEN** suggested tags for Part P, from P's own session or from a lot linked to it
- **WHEN** the operator adds one of them, or all of them, to P
- **THEN** the edit is saved; the same request targeting another Part is refused.

#### Scenario: Suggestion that still counts

- **GIVEN** a proposed value that still counts, from the current attempt or an earlier one
- **WHEN** the operator confirms it
- **THEN** the edit is saved as before.

#### Scenario: Manual edit

- **GIVEN** the same lot after attempt A was replaced
- **WHEN** the operator types a quantity by hand
- **THEN** it is saved under the existing Capture revision check, with no check of what is proposed.
