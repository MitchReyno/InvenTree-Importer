## MODIFIED Requirements

### Requirement: Provider bounded supervision and reap

Provider children SHALL be bounded to 256 KiB per frame, 2 MiB output, 128 KiB stderr and 5 minutes, except Claude VM tool turns, which use the tool-session limits of 4 MiB per frame, 512 MiB output and 8 MiB queued, and SHALL be aborted when the attempt's durable state, polled every 500 ms, stops being running. An aborted child's process group SHALL be killed and confirmed absent before settlement, with no inference retry. Raw output SHALL be retained only as the bounded, redacted per-turn record that `processing-agent-sessions` defines, and SHALL NOT reach application logs or error messages.

#### Scenario: Outcome mapping

- **GIVEN** a native attempt that is aborted, hits a login failure, or fails otherwise
- **WHEN** the runner settles it
- **THEN** it settles `interrupted`, `waiting_for_login` or `failed` respectively, the DBOS step is not retried, credentials are neither retained nor published, and stdout and stderr are kept only in the turn's redacted raw output record.

#### Scenario: Raw output stays out of logs

- **GIVEN** a host API-key turn whose CLI prints an accepted JSON frame containing the session capability on stdout and an error on stderr
- **WHEN** the turn fails and is settled
- **THEN** neither line appears in the server log, the failure diagnostic or any error response, and the turn's raw output record holds them with the capability redacted.

#### Scenario: Reap not confirmed

- **GIVEN** a child process group still present at the end of the 2-second reap deadline, after SIGKILL escalation
- **WHEN** the adapter closes it
- **THEN** a reap-pending error is raised and the lane stays held.

#### Scenario: Child ignores SIGTERM

- **GIVEN** a running child that ignores SIGTERM
- **WHEN** its job is cancelled
- **THEN** the process group is killed, its absence is confirmed before the terminal envelope is sent, and the lane is then released.

#### Scenario: Backpressured input

- **GIVEN** a child that stops reading its stdin
- **WHEN** the attempt is cancelled while a write is blocked
- **THEN** the write is interrupted and the child is reaped before the adapter returns.
