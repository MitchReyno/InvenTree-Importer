# command-refusals Specification

## Purpose

Tell an operator truthfully whether a command the intake API didn't complete was saved, so that they neither repeat one that can't succeed nor give up on one that did.

## Requirements

### Requirement: A refusal is answered the same way on every route

When a command or read is refused, the API SHALL answer with the refusal's own status and code, whichever module raised it and whichever route it was raised on. The route's module MAY choose the message and the recovery.

#### Scenario: Shared code refuses on another module's route

- **GIVEN** a capture edit that a Processing rule refuses with a 409 code
- **WHEN** the edit is sent
- **THEN** the answer is 409 with that code, not `invalid_request`, and nothing is saved

#### Scenario: A key reused for another command

- **GIVEN** a command key already used with a different payload
- **WHEN** a command that keeps a receipt under its key is sent with it, on any route
- **THEN** the answer is 409 `payload_conflict`

### Requirement: A command that meets damaged stored data says what became of this attempt

When the work of a command that keeps a receipt under its key finds stored data it can't trust, the attempt SHALL save nothing and the API SHALL answer 409 `stored_data_damaged`. When the damage is in the receipt of an earlier send, is found before that receipt is looked for, or is found after the command has saved or done something, the API SHALL answer 500 `internal_error`. Credential commands keep answers of their own.

#### Scenario: Approving a damaged preparation

- **GIVEN** a preparation whose stored plan no longer matches its digest
- **WHEN** the operator approves it
- **THEN** the answer is 409 `stored_data_damaged`, and no new approval or run is made

#### Scenario: Resending a saved command whose receipt is damaged

- **GIVEN** a command that was saved, whose stored receipt no longer matches its digest
- **WHEN** the same command is sent again with its key
- **THEN** the answer is 500 `internal_error`, because the command was saved

#### Scenario: A fault found before the receipt is looked for

- **GIVEN** a run whose stored plan is damaged, and sign-in mode, where starting a run reads it before looking for an earlier send
- **WHEN** the operator starts the run
- **THEN** the answer is 500 `internal_error`

#### Scenario: What the operator reads

- **GIVEN** a command answered with `stored_data_damaged`
- **WHEN** Review's run commands, Processing's session commands, or a page that uses the shared messages shows the failure
- **THEN** it says that this attempt saved nothing, that trying again won't help until the data is repaired, and that an earlier attempt that got no answer may have been saved

### Requirement: A read that meets damaged stored data fails as a server error

A read that finds stored data it can't trust SHALL answer 500 `internal_error`, unless it is one that leaves the damaged part out.

#### Scenario: Reading a run whose plan is damaged

- **GIVEN** a run whose stored plan no longer matches its digest
- **WHEN** its page reads it
- **THEN** the answer is 500 `internal_error`

#### Scenario: Records without its Processing part

- **GIVEN** a batch with one Processing record that contradicts another
- **WHEN** the operator opens Records
- **THEN** Records opens without what Processing would add, and the log names the fault
