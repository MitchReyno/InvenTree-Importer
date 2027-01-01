# frontend-api-access Specification

## Purpose
The running frontend talks only to the intake API. Credential changes, live updates and every other programmatic request use that API on the page's own origin, so the page has no second backend.

## Requirements

### Requirement: Programmatic requests go to the intake API

Bundle assets, including lazy-loaded route chunks, SHALL load as they do now and are not intake API requests. Calls to `fetch`, `XMLHttpRequest`, `sendBeacon`, `WebSocket` and `EventSource`, including a script the bundler injects, SHALL be made only by the page's intake transport and, for the live socket, the live-socket module. Each such call SHALL target the page origin under `/api/v1`. The transport SHALL refuse any other target before it is sent.

#### Scenario: A page request

- **GIVEN** the running app
- **WHEN** it fetches data, sends a command or opens its live socket
- **THEN** the request URL is the page's own origin and a path under `/api/v1`

#### Scenario: Source check

- **GIVEN** the frontend source
- **WHEN** its request-target check runs
- **THEN** a `fetch`, `XMLHttpRequest`, `sendBeacon`, `WebSocket` or `EventSource` outside `frontend/src/lifecycle/write-gate.ts` and `frontend/src/components/operations/LiveUpdates.tsx` fails the check

#### Scenario: A target refused at send time

- **GIVEN** the intake transport
- **WHEN** a caller hands it a target that is not the page origin under `/api/v1`, including a `Request` built with that URL
- **THEN** the transport refuses it before anything is sent

#### Scenario: A route chunk

- **GIVEN** a lazy-loaded route chunk
- **WHEN** the app loads it
- **THEN** that load is not an intake API request, and the source check allows it

#### Scenario: Production bundle

- **GIVEN** the production build, loaded where the browser has no modulepreload support
- **WHEN** the page loads
- **THEN** no script calls `fetch` or opens a socket for an asset URL, and native module and stylesheet loads still run

#### Scenario: Development page

- **GIVEN** the development UI
- **WHEN** its page loads in a browser
- **THEN** the page attempts no WebSocket except the intake API's live path, counting an attempt the server does not accept

### Requirement: Clicked links are not app requests

A link the operator activates SHALL be ordinary browser navigation. The InvenTree target link, the ChatGPT device-code page, the ChatGPT security-settings link and an agent-cited web page the contract accepts SHALL open in the browser. The frontend SHALL NOT fetch those URLs itself.

#### Scenario: A cited page

- **GIVEN** a session history entry whose link is an accepted web page
- **WHEN** the operator opens it
- **THEN** the browser navigates to that page, and the app does not request that URL
