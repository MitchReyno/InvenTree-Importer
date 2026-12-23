## ADDED Requirements

### Requirement: Run commands check access

In sign-in mode, starting or recovering a run SHALL require a check of the signed-in operator's InvenTree permissions made for that request, completed before the command is recorded. Cancelling a run SHALL require only the operator's current session, so writing can be stopped when access is denied or can't be checked. Losing access MUST NOT stop a run that has already started.

#### Scenario: Permission removed between approval and start

- **GIVEN** an approved run that hasn't started, and an operator who has since lost a needed permission
- **WHEN** they start it
- **THEN** it is refused with `access_denied`, nothing is sent to InvenTree, and the approval is kept.

#### Scenario: Start during an outage

- **GIVEN** an approved run that hasn't started, a check granted one minute ago and an InvenTree that has stopped
- **WHEN** the operator starts it
- **THEN** it is refused with `access_unverified`, and can be started once InvenTree answers.

#### Scenario: Cancel after losing access

- **GIVEN** a run in progress and an operator whose access is denied
- **WHEN** they cancel it
- **THEN** the cancellation is recorded, and no other workspace data is returned.

#### Scenario: Cancel when signed out

- **GIVEN** a run in progress and no session
- **WHEN** a cancel command is sent
- **THEN** it is refused with 401 `sign_in_required`.
