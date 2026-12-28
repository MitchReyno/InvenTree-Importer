## MODIFIED Requirements

### Requirement: Access is rechecked while a session is open

In sign-in mode, bootstrap, reads, commands and live connections SHALL follow this rule, except where another requirement needs a check made for the request. A granted check SHALL be used for at most 60 seconds before InvenTree is asked again. If InvenTree is unreachable, meaning no connection, a timeout or a 502, 503 or 504 answer, it SHALL remain usable for at most 15 minutes after it was made. Losing access MUST NOT delete saved work, approvals or results.

#### Scenario: Permission removed during use

- **GIVEN** an open session whose owner loses a needed permission
- **WHEN** they use the app more than 60 seconds after the last check
- **THEN** access is refused with `access_denied`, and their saved batches are unchanged.

#### Scenario: Short InvenTree outage

- **GIVEN** a granted check made 5 minutes ago and an InvenTree that has stopped
- **WHEN** the owner saves an edit
- **THEN** the edit is saved.

#### Scenario: Bootstrap during a short outage

- **GIVEN** a granted check made 5 minutes ago and an InvenTree that has stopped
- **WHEN** an open page reconnects and reads bootstrap again
- **THEN** access is still granted, and the page is unchanged.

#### Scenario: Token revoked in InvenTree

- **GIVEN** an open session whose InvenTree tokens were revoked there
- **WHEN** access is next checked
- **THEN** the session ends, and the owner is asked to sign in.

#### Scenario: Approvals become able to write

- **GIVEN** a session granted while approvals couldn't write, whose owner lacks `stock` `add`
- **WHEN** the server restarts with approvals able to write
- **THEN** the earlier check isn't used, and access is refused with `access_denied`.

#### Scenario: InvenTree answers with an error

- **GIVEN** a granted check made 2 minutes ago, and an InvenTree that now answers identity reads with a 500
- **WHEN** the owner opens a batch
- **THEN** the request is refused with `access_unverified`, without the outage allowance.

#### Scenario: Long InvenTree outage

- **GIVEN** a granted check made 16 minutes ago and an InvenTree that has stopped
- **WHEN** the owner opens a batch
- **THEN** the request is refused with `access_unverified`.

#### Scenario: Owner deactivated in InvenTree

- **GIVEN** a granted check made 2 minutes ago, and an owner since deactivated in InvenTree, which now answers their role read with no roles
- **WHEN** access is next checked
- **THEN** access is refused with `access_denied`, without the outage allowance.
