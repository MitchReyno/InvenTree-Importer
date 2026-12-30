# Capability delta

## Purpose

Tell an operator truthfully whether a command the intake API didn't complete was saved, so that they neither repeat one that can't succeed nor give up on one that did.

## ADDED Requirements

### Requirement: A refusal is answered the same way on every route

When a command or read is refused, the API SHALL answer with the refusal's own status and code, whichever module raised it and whichever route it was raised on. The route's module MAY choose the message and the recovery.

#### Scenario: Shared code refuses on another module's route

- **GIVEN** a capture edit that a Processing rule refuses with a 409 code
- **WHEN** the edit is sent
- **THEN** the answer is 409 with that code, not `invalid_request`, and nothing is saved

#### Scenario: A key reused for another command

- **GIVEN** a command key already used with a different payload
- **WHEN** a command is sent with it on any route that takes a key
- **THEN** the answer is 409 `payload_conflict`

### Requirement: Damaged stored data is refused only when nothing was saved

When a command that keeps a receipt under its key finds stored data it can't trust, it SHALL save nothing. If it has ruled out that what it asks for was already accepted, under this key or another, the API SHALL answer 409 `stored_data_damaged`. Otherwise it SHALL answer 500 `internal_error`. Credential commands keep answers of their own.

#### Scenario: Approving a damaged preparation

- **GIVEN** a preparation whose stored plan no longer matches its digest
- **WHEN** the operator approves it for the first time
- **THEN** the answer is 409 `stored_data_damaged`, and no approval or run exists

#### Scenario: Resending a saved command whose receipt is damaged

- **GIVEN** a command that was saved, whose stored receipt no longer matches its digest
- **WHEN** the same command is sent again with its key
- **THEN** the answer is 500 `internal_error`, because the command was saved

#### Scenario: Approving again with a new key

- **GIVEN** a preparation that was approved, whose reply was lost, and whose run is damaged
- **WHEN** the operator approves it again, which sends a new key
- **THEN** the answer is 500 `internal_error`, because the approval exists

#### Scenario: A fault found before the earlier send is looked for

- **GIVEN** a run whose stored plan is damaged, and sign-in mode, where starting a run reads it before looking for an earlier send
- **WHEN** the operator starts the run
- **THEN** the answer is 500 `internal_error`

#### Scenario: What the operator reads

- **GIVEN** a command answered with `stored_data_damaged`
- **WHEN** the page shows the failure
- **THEN** it says that nothing was saved and that trying again won't help, on Review and Processing as elsewhere

### Requirement: A read that meets damaged stored data fails as a server error

A read that finds stored data it can't trust SHALL answer 500 `internal_error`, unless it is one that leaves the damaged part out.

#### Scenario: Reading a run whose plan is damaged

- **GIVEN** a run whose stored plan no longer matches its digest
- **WHEN** its page reads it
- **THEN** the answer is 500 `internal_error`

#### Scenario: Records without its Processing part

- **GIVEN** a batch with one damaged Processing record
- **WHEN** the operator opens Records
- **THEN** Records opens without what Processing would add, as it does when Processing can't be read
