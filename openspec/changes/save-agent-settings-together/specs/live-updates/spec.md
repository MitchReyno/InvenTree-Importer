## ADDED Requirements

### Requirement: Live agent settings revision hint

A subscribed socket SHALL receive an `agent_settings` frame carrying only the agent settings revision when a pass reads a revision different from the one its last pass read and sends no `ready`. The revision SHALL reflect only committed saves, and the frame MUST NOT carry settings, credential facts or commands. The browser SHALL treat the frame as it treats a `changed` frame: a hint to refresh its retained reads.

#### Scenario: A committed save

- **GIVEN** two subscribed sockets whose next pass sends no `ready`
- **WHEN** an agent settings save commits
- **THEN** each socket receives one `agent_settings` frame with the new revision, and no second frame while the revision stays the same

#### Scenario: A save in the pass that replaces ready

- **GIVEN** a subscribed socket
- **WHEN** an agent settings save commits before its next pass, and so does a new batch that enters the socket's tracked streams
- **THEN** the pass sends the replacement `ready`, on which the browser refreshes its reads, and no `agent_settings` frame for that save, then or on a later pass

#### Scenario: An uncommitted save

- **GIVEN** a subscribed socket and a transaction that has written a new settings revision but not committed
- **WHEN** the socket's pass runs
- **THEN** no frame carries the uncommitted revision, whatever else the pass sends, including a frame for an earlier committed revision the socket has not yet read. The uncommitted one is announced only by the first pass that reads it committed, when that pass sends no `ready`

#### Scenario: A save before the first pass

- **GIVEN** a client that read the agent settings and then subscribes
- **WHEN** a save commits before the socket's first pass
- **THEN** no `agent_settings` frame is sent for it, and the browser reads the saved settings when it refreshes its reads on `ready`

#### Scenario: The browser receives the frame

- **GIVEN** a page holding the agent settings read and another read
- **WHEN** an `agent_settings` frame arrives
- **THEN** both reads are refreshed, as on a `changed` frame, and a frame of this type with any other field is refused as an invalid frame
