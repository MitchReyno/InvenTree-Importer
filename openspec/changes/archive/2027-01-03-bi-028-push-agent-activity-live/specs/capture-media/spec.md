## ADDED Requirements

### Requirement: Delete confirms a current removal impact

A delete request SHALL carry the removal impact it was confirmed against, as part of its idempotency identity. An exact retry of a committed delete SHALL return its receipt. For a new delete, under its lock, the server SHALL recompute the impact and refuse, with nothing removed, if it differs. The browser SHALL enable Delete only while the removal-impact read it shows is current after the latest relevant hint.

#### Scenario: Relink changes the impact

- **GIVEN** a delete dialog showing that removing a photo leaves no lot without evidence
- **WHEN** a lot is relinked in another tab so that the photo becomes its only supporting evidence, and the operator confirms before the hint arrives
- **THEN** the server refuses the delete as stale, and nothing is removed.

#### Scenario: Retry after a lost response

- **GIVEN** a committed delete whose response was lost
- **WHEN** the browser retries with the same key and confirmed impact
- **THEN** the server returns the original receipt without recomputing the impact; the same key with a different confirmed impact is refused as a conflict.

#### Scenario: Retry of a delete that never arrived

- **GIVEN** a retained delete whose outcome is unknown, which the server never received
- **WHEN** the operator retries it after a lot's evidence changed what it would do
- **THEN** the server refuses it, nothing is removed, and the browser says that what it would do changed; if nothing changed, the files are removed.

#### Scenario: Impact unchanged

- **GIVEN** a delete dialog whose impact is still current
- **WHEN** the operator confirms
- **THEN** the photo is removed as before.
