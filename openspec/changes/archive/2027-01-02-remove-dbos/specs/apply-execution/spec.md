## ADDED Requirements

### Requirement: Apply starts only from the runner

Physical apply SHALL start only from the explicit runner process after a durable start command for an approved run. Approval, web startup, module import, migrations and the recovery of a claimed dispatch MUST NOT start a physical writer.

#### Scenario: Approval before dispatch

- **GIVEN** an accepted approval
- **WHEN** no start command has been sent
- **THEN** the run reports dispatch `not_requested` and the target has received no request.

#### Scenario: Runner restarted after a claim

- **GIVEN** a run whose dispatch was already claimed
- **WHEN** its runner has ended and another starts
- **THEN** the new runner waits until no apply process can still send for the deployment, starts no new physical writer, and settles the dispatch from the run's journal.

#### Scenario: Database lost as apply ends

- **GIVEN** a claimed dispatch whose apply has ended
- **WHEN** the intake database fails as the runner settles the dispatch, and the runner keeps its lock
- **THEN** the runner tries again until the database returns, launches nothing more, settles the dispatch from the journal and releases the source if the journal is settled.

#### Scenario: Database restarted during apply

- **GIVEN** a claimed dispatch whose apply is running
- **WHEN** the intake database ends every connection
- **THEN** apply sends nothing more, and the runner exits with an error once apply has ended. It settles the dispatch from the journal first if the database is back and no other runner holds the lock, and otherwise the next runner does.

### Requirement: One apply runner for a deployment

An apply runner SHALL hold its deployment's runner lock before it takes or inspects any dispatch, and SHALL refuse to start while another runner holds it. A claim MUST NOT commit unless its runner still holds the lock. A runner that loses it SHALL stop its apply process at its next step, wait for it to end and exit. An apply process MUST NOT send anything once another runner has settled its dispatch.

#### Scenario: Second runner

- **GIVEN** a runner that is applying a run
- **WHEN** a second runner for the same deployment starts
- **THEN** it refuses with `apply_runner_already_running`, and the first run's dispatch and source are unchanged.

#### Scenario: Lock lost during apply

- **GIVEN** a runner whose apply process is running
- **WHEN** the runner's lock connection is lost
- **THEN** apply stops before its next step, no other dispatch starts, and the dispatch is settled from the journal by this runner if no other holds the lock, and otherwise by the one that does.

#### Scenario: Lock lost without the runner noticing

- **GIVEN** a runner that has claimed a dispatch and lost its lock without noticing, and whose apply process has sent nothing yet
- **WHEN** another runner starts and settles that dispatch
- **THEN** the first runner's apply process ends without sending anything, and its next claim is refused.

### Requirement: Dispatches run one at a time, in order

The runner SHALL take queued dispatches one at a time, oldest first, and try a waiting one again until it is decided or cancelled.

#### Scenario: Waiting dispatch ahead of another

- **GIVEN** a dispatch waiting for its writer and another queued behind it
- **WHEN** the writer check passes
- **THEN** the first runs to its end before the second is taken.

#### Scenario: Host claim left by a dead runner

- **GIVEN** a queued dispatch and the host claim of a runner that was killed during apply
- **WHEN** a new runner takes the dispatch
- **THEN** it stays queued and nothing is sent while that claim remains.

### Requirement: Dispatches that can't run are settled

A dispatch whose attempt fails for a reason that won't pass SHALL be settled: as interrupted with `dispatch_refused` and nothing sent if it was never claimed, and otherwise from the run's journal. An operator SHALL be able to cancel a refused or interrupted run that has no unknown result, which SHALL release its source once its journal is settled and end the run. A refusal of the runner's own configuration SHALL stop the runner and leave a queued dispatch queued.

#### Scenario: Refused before the claim

- **GIVEN** a queued resume whose own stored command doesn't match its run, and another queued behind it
- **WHEN** the runner takes it
- **THEN** it is settled as interrupted with `dispatch_refused`, nothing is sent, the run needs checking and can be resumed, and the next dispatch runs.

#### Scenario: Refused run cancelled

- **GIVEN** a run whose first dispatch was refused before its claim
- **WHEN** the operator cancels the run
- **THEN** its source is released, the run no longer needs checking, and its lots can be approved again.

#### Scenario: Refused again after an earlier cancellation

- **GIVEN** a run that was cancelled and then resumed
- **WHEN** the resumed dispatch is refused
- **THEN** the run needs checking until it is resumed or cancelled again, the earlier cancellation ends nothing, and the source is free, as it was before the resume.

#### Scenario: Refused after the claim

- **GIVEN** a claimed dispatch left running, and a writer check that is refused for good
- **WHEN** the runner inspects it
- **THEN** it is settled from the run's journal, and a run that isn't over can be recovered.

#### Scenario: Runner with the wrong profile

- **GIVEN** a queued dispatch and a runner whose profile no longer matches its deployment
- **WHEN** the runner takes the dispatch
- **THEN** the runner stops, and the dispatch stays queued for a runner with the right configuration.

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
- **THEN** it stays queued and sends no request of the run while that claim is held, and runs once the claim is gone.

## REMOVED Requirements

### Requirement: Apply launch is explicit and separate

**Reason**: it named the scheduler's acknowledgement and recovery, and there is no scheduler.

**Migration**: "Apply starts only from the runner" keeps its rules, and adds that a claimed dispatch is inspected only once nothing can still send.
