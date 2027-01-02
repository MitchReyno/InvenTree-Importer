## MODIFIED Requirements

### Requirement: Exact approval command

Approval SHALL accept only the preparation ID, expected plan SHA-256, review fingerprint, selected lot IDs and target revision, take the actor from the server, and refuse any mismatch with `approval_binding_mismatch`. After rechecking reviews, issues, source history and target, and requiring the re-derived plan to equal the retained bytes, it SHALL commit approval, run, operations, command and event together, meaning only that approval was accepted.

#### Scenario: Stale preparation

- **GIVEN** a preparation for lot A
- **WHEN** A's facts change and the old preparation is approved
- **THEN** approval is refused with `stale_preparation` and no approval or run exists.

#### Scenario: Replay after a later edit

- **GIVEN** an accepted approval
- **WHEN** the same approval request is replayed after the draft changed or fake stock was deleted
- **THEN** the original approval and run are returned, and no new run is allocated.

#### Scenario: Lost commit acknowledgement

- **GIVEN** an approval whose database COMMIT acknowledgement is lost
- **WHEN** the client repeats the request
- **THEN** the original approval and run are recalled, and no replacement authority is created.

#### Scenario: Body tries to widen authority

- **GIVEN** a preparation
- **WHEN** an approval body adds an effect list, actor, filename or target URL
- **THEN** the request is refused by schema validation.
