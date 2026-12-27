## ADDED Requirements

### Requirement: Run commands check access

In sign-in mode, starting or recovering a run SHALL require a check of the signed-in operator's InvenTree permissions made for that request, completed before the command is recorded. Repeating a start that was already accepted SHALL need ordinary access only. A server running without a deployment SHALL refuse a new start and any recovery. Losing access MUST NOT stop a run that has already started.

#### Scenario: Permission removed between approval and start

- **GIVEN** an approved run that hasn't started, and an operator who has since lost a needed permission
- **WHEN** they start it
- **THEN** it is refused with `access_denied`, nothing is sent to InvenTree, and the approval is kept.

#### Scenario: Start during an outage

- **GIVEN** an approved run that hasn't started, a check granted one minute ago and an InvenTree that has stopped
- **WHEN** the operator starts it
- **THEN** it is refused with `access_unverified`, and can be started once InvenTree answers.

#### Scenario: Start on a server that can't write

- **GIVEN** a run approved earlier, and a server in sign-in mode now running without a deployment
- **WHEN** the operator starts or recovers the run
- **THEN** it is refused, and no dispatch is recorded.

#### Scenario: Accepted start repeated during an outage

- **GIVEN** a start that was accepted but whose response was lost, a check granted one minute ago and an InvenTree that has stopped
- **WHEN** the same request is repeated with its idempotency key
- **THEN** the original result is returned, and the run isn't queued twice.

#### Scenario: Cancel during a short outage

- **GIVEN** a run in progress, a check granted 5 minutes ago and an InvenTree that has stopped
- **WHEN** the operator cancels the run
- **THEN** the cancellation is recorded without a fresh check.
