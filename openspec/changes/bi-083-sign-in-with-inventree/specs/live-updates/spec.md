## ADDED Requirements

### Requirement: Live connections end with the session

In sign-in mode, a live connection SHALL open only for a session with granted access. The server SHALL close it within 15 seconds of the session ending or its access being refused, and MUST NOT send further workspace updates on it after that is known.

#### Scenario: Signed out in another tab

- **GIVEN** two tabs of one session with live connections
- **WHEN** the operator signs out in one tab
- **THEN** both connections close within 15 seconds, and neither can reconnect without a new sign-in.

#### Scenario: Permission removed with an idle tab

- **GIVEN** an open live connection and no other requests
- **WHEN** a needed permission is removed in InvenTree
- **THEN** the connection closes within 90 seconds.

#### Scenario: No session

- **GIVEN** a server in sign-in mode and a browser without a session
- **WHEN** it requests the live upgrade
- **THEN** it receives HTTP 403 `live_unavailable`.
