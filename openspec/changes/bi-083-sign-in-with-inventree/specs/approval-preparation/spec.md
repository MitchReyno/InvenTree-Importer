## ADDED Requirements

### Requirement: Approval checks the approver's access

In sign-in mode, an approval SHALL require a check of the signed-in operator's InvenTree permissions made for that request, completed before anything is recorded. If the check is not granted, the approval SHALL be refused with `access_denied` or `access_unverified`, and no approval, run or command SHALL exist. The approval SHALL record the operator the server signed in, never one named by the request.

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
