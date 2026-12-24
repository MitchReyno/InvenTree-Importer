## ADDED Requirements

### Requirement: Approval checks the approver's access

In sign-in mode, a new approval SHALL require a check of the signed-in operator's InvenTree permissions made for that request, completed before anything is recorded. Otherwise it SHALL be refused with `access_denied` or `access_unverified`, and no approval, run or command SHALL be created. The approval SHALL record the operator the server signed in, never one named by the request.

#### Scenario: Permission removed after preparation

- **GIVEN** a prepared lot, and an operator whose InvenTree `stock` `add` permission was then removed
- **WHEN** they approve it
- **THEN** approval is refused with `access_denied`, and no approval or run exists.

#### Scenario: InvenTree can't be reached

- **GIVEN** a session whose last check was granted one minute ago, and an InvenTree that doesn't answer
- **WHEN** the operator approves a prepared lot
- **THEN** approval is refused with `access_unverified`, the preparation is kept, and the same request can succeed once InvenTree answers.

#### Scenario: Signing in again doesn't approve

- **GIVEN** an approval refused because the session had ended
- **WHEN** the operator signs in again
- **THEN** nothing is approved until they send the approval again.

### Requirement: Repeated approvals need ordinary access only

In sign-in mode, repeating an approval that was already accepted SHALL need the same access as any other request, without a check made for that request, and SHALL return the original result.

#### Scenario: Accepted approval repeated during an outage

- **GIVEN** an accepted approval whose response was lost, a check granted one minute ago and an InvenTree that has stopped
- **WHEN** the same preparation is approved again, with the same or a new idempotency key
- **THEN** the original approval and run are returned.
