## ADDED Requirements

### Requirement: A running worker confirms a settled reap

Cancelling a session SHALL abort its active turn and ask the guest whether that turn's process has been removed. The removal check SHALL keep asking until its time budget ends. A dropped check or a missing receipt SHALL NOT end that budget early. An unconfirmed reap SHALL keep the slot occupied and the session visible.

A session worker that stays up SHALL check again, on a bounded interval, each held slot whose turn that worker is not currently driving. It SHALL release a slot only when the check confirms that the turn started nothing outside the worker, or that the guest confirms removal for the turn's exact command. The release SHALL leave the session no longer running, SHALL revoke its capability, and SHALL keep that turn's first diagnostic. The worker SHALL keep serving while a slot stays unconfirmed. It SHALL NOT stop or kill a process to confirm removal.

#### Scenario: A dropped removal probe is asked again

- **GIVEN** a running VM turn that is cancelled
- **WHEN** the first removal probe ends without a confirmation and a later probe within the same budget answers that the worker was removed
- **THEN** the slot is released by that turn, the session is no longer running, and the turn's diagnostic is the cancellation rather than an unconfirmed reap

#### Scenario: The same worker confirms a reap it already missed

- **GIVEN** a session worker that stayed up, a slot it still holds, and a turn that already recorded an unconfirmed reap
- **WHEN** the guest later confirms removal for that turn's exact command
- **THEN** the slot is released without restarting the worker, the session is no longer running, and the unconfirmed reap remains that turn's only diagnostic

#### Scenario: No receipt yet

- **GIVEN** a held slot whose turn this worker is not driving, and a guest that has no matching removal receipt
- **WHEN** the running worker checks settled slots
- **THEN** the slot stays held, the session keeps its state, and the worker keeps serving other sessions

#### Scenario: A turn still in flight is not probed

- **GIVEN** a session worker driving a turn that still holds its slot
- **WHEN** the running worker checks settled slots
- **THEN** that slot is not released and its turn is not asked for a removal receipt
