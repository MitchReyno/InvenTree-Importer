## ADDED Requirements

### Requirement: Queued sessions start from their own records

Each attempt's command SHALL commit with the domain change that created it, and the queued session SHALL be the only record that a turn is owed. A session worker SHALL look for queued sessions with a current attempt, of its actor, target and context, and of the profiles it runs, in the order they take slots, and SHALL start each through its claim.

#### Scenario: Started once

- **GIVEN** a queued session whose turn this worker has started
- **WHEN** the worker looks again
- **THEN** no second turn starts for it.

#### Scenario: Worker stopped before a start

- **GIVEN** a start that committed while no worker was running
- **WHEN** a worker starts
- **THEN** it starts the session from its row, and the operator does nothing.

#### Scenario: No free slot

- **GIVEN** every slot is held and two sessions are queued
- **WHEN** a slot is released
- **THEN** the session first in the slot order takes it at the worker's next look.

### Requirement: Sessions that can't start hold nothing back

A queued session that can't start MUST NOT keep later sessions from starting. It SHALL be tried again within about a minute, or at once when it is queued again, unless its first turn belongs to another handler version. A session whose turn was put back before it ran SHALL be tried again at once the first time, and after a second time running within about a minute.

#### Scenario: Older sessions that can't start

- **GIVEN** more queued sessions than one look reads, all older than an Examine lead, and none of a profile this worker runs
- **WHEN** the worker looks
- **THEN** the lead starts.

#### Scenario: A session that fails before its turn

- **GIVEN** one free slot, and a queued session whose claim fails each time ahead of one that can start
- **WHEN** the worker looks
- **THEN** the failure is logged, the later session starts, and the first is tried again later.

### Requirement: First turns keep to their handler version

Before a session's first turn, the worker SHALL check the retained command's handler version, attempt, scope and payload digest, and MUST NOT start the turn if any differs. A session that has run SHALL continue under a newer handler.

#### Scenario: Retained command from an older handler

- **GIVEN** a queued attempt that has never run, whose retained command names an earlier handler version
- **WHEN** a newer worker runs
- **THEN** the command is not executed under the newer build, the attempt shows the `worker_version_conflict` blocker, later sessions still start, and an explicit fresh attempt is needed.

#### Scenario: A later turn after an upgrade

- **GIVEN** a session that has run, whose retained command names an earlier handler version
- **WHEN** it is queued again under a newer worker of its profile
- **THEN** its next turn starts.

## REMOVED Requirements

### Requirement: Processing durable command dispatch

**Reason**: commands are no longer copied to DBOS, so there is no delivery, acknowledgement or conflict to specify.

**Migration**: these rules move:

- "Queued sessions start from their own records" keeps the commit, scope, order and current-attempt rules, and "Sessions that can't start hold nothing back" keeps unrelated work going.
- "First turns keep to their handler version" keeps the version rule, its blocker and the payload check.
- The profile is checked when sessions are looked for and at the claim.
- Successors are still queued only once their lot's identity is stable, as "Successors start on a stable identity" in processing-stage-pipeline says.
- The channel binding check at the claim goes. The code never made it: the web API stores the channel's digest with the attempt and nothing reads it.
