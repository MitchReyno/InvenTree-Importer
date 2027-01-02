## MODIFIED Requirements

### Requirement: Shutdown settles in-flight turns

When a session worker is asked to stop, it SHALL stop each in-flight turn and wait a bounded time for the turn to settle before closing its VM bridge, tool server or database connections. A turn whose child's reap is confirmed within that wait SHALL settle through the normal path: its slot released, its capability revoked and its session interrupted. A turn whose reap is not confirmed SHALL keep its slot.

#### Scenario: Reap confirmed during shutdown

- **GIVEN** a running VM tool turn whose guest confirms the worker's removal 12 seconds after the turn is stopped
- **WHEN** the session worker receives SIGTERM
- **THEN** the worker waits for that confirmation before exiting, the slot is free, the session is `interrupted` with an `agent_worker_interrupted` failure, and its capability is revoked

#### Scenario: Reap not confirmed during shutdown

- **GIVEN** a running VM tool turn whose guest never confirms the worker's removal
- **WHEN** the session worker receives SIGTERM
- **THEN** the worker exits after its bounded wait and the slot stays held by that attempt
