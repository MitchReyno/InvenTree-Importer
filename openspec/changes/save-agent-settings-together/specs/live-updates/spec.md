## ADDED Requirements

### Requirement: Live agent settings revision hint

A subscribed socket SHALL receive an `agent_settings` frame carrying only the agent settings revision when a pass reads a revision different from the one that socket last sent. The revision SHALL reflect only committed saves, and the frame MUST NOT carry settings, credential facts or commands. The browser SHALL treat it, and a `ready` with a revision its settings read lacks, as a hint to refresh that read, and MUST NOT change a draft.

#### Scenario: A committed save

- **GIVEN** two subscribed sockets
- **WHEN** an agent settings save commits
- **THEN** each socket receives one `agent_settings` frame with the new revision, and no second frame while the revision stays the same

#### Scenario: A save before the first pass

- **GIVEN** a client that read the agent settings at revision `n` and then subscribes
- **WHEN** a save commits before the socket's first pass
- **THEN** the initial `ready` carries `n + 1`, and the browser refreshes its agent settings read

#### Scenario: A draft is open

- **GIVEN** Settings › Agents with unsaved changes
- **WHEN** an `agent_settings` frame arrives
- **THEN** the agent settings read is refreshed and every unsaved value stays as the operator left it

## MODIFIED Requirements

### Requirement: Live authorized channel

The web process SHALL serve the `bench-intake-live/4` WebSocket at `/api/v1/live` only to same-origin clients of a configured server, with at most eight connections. Each socket MUST authorize itself with one text `subscribe` frame carrying the current bootstrap CSRF token within five seconds; the token never appears in the URL.

#### Scenario: Valid subscription

- **GIVEN** a configured server and a same-origin socket
- **WHEN** the client sends `subscribe` with the current CSRF token and its retained cursors
- **THEN** the server replies with a `ready` frame listing the current cursor for each tracked stream (up to the newest 100 streams in scope, setting `truncated: true` when more exist) and the current agent settings revision.

#### Scenario: Refused subscription

- **GIVEN** an open socket
- **WHEN** it sends a wrong CSRF token or two cursors for the same stream at different sequences (`subscription_refused`), a `bench-intake-live/4` subscription carrying `batch_id`, two identical cursors, or a binary or second frame (`invalid_subscription`), or sends no subscription within five seconds (`subscription_required`)
- **THEN** the server closes it with code 1008 and the reason shown.

#### Scenario: Protocol mismatch

- **GIVEN** an open socket
- **WHEN** the subscription names another protocol version such as `bench-intake-live/3` or `bench-intake-live/2`
- **THEN** the server closes it with code 1002 (`version_mismatch`), distinct from 1008 (`invalid_subscription`), so the client can require a reload.

#### Scenario: Refused upgrade

- **GIVEN** a different Origin, a server in `setup_required`, or eight open connections
- **WHEN** a client requests the upgrade
- **THEN** it receives HTTP 403 `live_unavailable`.
