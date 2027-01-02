## MODIFIED Requirements

### Requirement: Active-agent occupancy and scoped freshness

Workflow details SHALL show retained active-agent sessions using authorized actor/target/context scope.

- Physical lane occupancy SHALL remain active even if a session has logically been cancelled or superseded.
- No-active-agents SHALL be asserted only from a fresh complete active-session read.
- Target/context changes SHALL invalidate previous observations, and WebSocket hints SHALL trigger scoped retained reads with existing polling fallback.
- While the live channel is healthy, the work read SHALL be refreshed by relevant hints and SHALL attempt a verification read every 45 seconds. The 60-second freshness limit and the unavailable state still apply when a read is slow or fails. The read SHALL poll at the retained fallback interval whenever the channel is truncated or unavailable.
- Each listed session SHALL show its latest retained status line with its time, or a newer line pushed by live progress, and whether it is running, queued, or waiting for input. For an attempt that is cancelled or superseded, its stage's summary SHALL leave the line out, even if the session still reports `running`, and the session's own row SHALL show its state beside the line; its physical slot occupancy stays visible.
- Waiting sessions SHALL be distinguishable from sessions that occupy a concurrency slot.

#### Scenario: Cancelled session still occupies a lane

- **GIVEN** a cancelled session with `occupies_lane` true
- **WHEN** workflow details show agents
- **THEN** that session remains visibly active with its logical state and a link to its owning view; it is not reported as released.

#### Scenario: Active session beyond history page one

- **GIVEN** an occupied session outside the first history page
- **WHEN** the header obtains its bounded active-session projection
- **THEN** the session is included or coverage is explicitly partial; an empty first history page never becomes proof of no active agents.

#### Scenario: Latest status line

- **GIVEN** a running Examine session whose latest status line is "Comparing markings with datasheet candidates"
- **WHEN** workflow details open
- **THEN** that line and its time are shown for the session, and a waiting session is labelled waiting for input without counting as occupying a slot.

#### Scenario: New status line on a live channel

- **GIVEN** a healthy, untruncated live channel, workflow details open, and a healthy work read
- **WHEN** a session whose attempt is still eligible publishes a new status line, its covering frame is `status`-only, and the browser has its complete progress
- **THEN** for a running session included in the bounded work result, the details show the new line and its time from the pushed progress, the hint triggers no work read (the verification timer is unaffected), and the next work read with the same or a newer status sequence replaces it.

#### Scenario: Quiet channel and Resume

- **GIVEN** a healthy live channel, a paused batch in the details, and no hints for two minutes
- **WHEN** the operator presses Resume
- **THEN** Resume is available only while the newest successful work read is settled, inside the 60-second limit and started after the last relevant hint, and the press is checked against that read again at dispatch.

#### Scenario: Verification read fails on a quiet channel

- **GIVEN** a healthy live channel and no hints
- **WHEN** the verification reads fail for over 60 seconds
- **THEN** the work observation expires, the details show it as unavailable, and Resume is unavailable.
