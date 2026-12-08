# frontend-api-access

## Purpose

The running frontend talks only to the intake API. Credential changes, live updates and every other programmatic request use that API on the page's own origin, so the page has no second backend.

## ADDED Requirements

### Requirement: Programmatic requests go to the intake API

Every programmatic request the frontend makes SHALL go to the intake API on the page's own origin, under `/api/v1`. This includes `fetch`, `XMLHttpRequest`, `sendBeacon` and `WebSocket`. The live updates socket SHALL be the intake API's live path on that origin. A request to any other origin, or to any other path on the page origin, SHALL NOT be present in the frontend source.

#### Scenario: A page request

- **GIVEN** the running app
- **WHEN** it fetches data, sends a command or opens its live socket
- **THEN** the request URL is the page's own origin and a path under `/api/v1`

#### Scenario: Source check

- **GIVEN** the frontend source
- **WHEN** its request-target check runs
- **THEN** a programmatic request aimed outside the page origin's `/api/v1` paths fails the check

### Requirement: Clicked links are not app requests

A link the operator activates SHALL be ordinary browser navigation. The InvenTree target link, the ChatGPT device-code page, the ChatGPT security-settings link and an agent-cited web page the contract accepts SHALL open in the browser. The frontend SHALL NOT fetch those URLs itself.

#### Scenario: A cited page

- **GIVEN** a session history entry whose link is an accepted web page
- **WHEN** the operator opens it
- **THEN** the browser navigates to that page, and the app does not request that URL
