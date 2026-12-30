## MODIFIED Requirements

### Requirement: Apply single physical writer

Before any of a run's requests, the supervisor SHALL hold a non-expiring host-level claim and the writer SHALL hold a dedicated, never-reconnected PostgreSQL advisory connection for the deployment. A replacement writer MUST NOT start until the supervisor has observed the original child exit, and no heartbeat, timeout or stale-process check SHALL release a claim. Checking an effect or attachment again SHALL hold both claims too, as any other request of its run does.

#### Scenario: Database connection lost

- **GIVEN** a physical child whose dedicated database connection drops while it survives
- **WHEN** another writer tries to start
- **THEN** the host claim refuses it until the original child is reaped, and the original sends no further request.

#### Scenario: Supervisor killed mid-request

- **GIVEN** a supervisor killed while its child's stock request is in flight
- **WHEN** apply is attempted again
- **THEN** the claim is still held and exactly one stock record exists.

#### Scenario: Read-only verification beside the writer

- **GIVEN** a writer holding its target's host claim
- **WHEN** a check of an earlier run's effect or attachment on that target is dispatched to another writer
- **THEN** the claim refuses it before it sends any request of the run, and the check is offered again once its dispatch is settled.
