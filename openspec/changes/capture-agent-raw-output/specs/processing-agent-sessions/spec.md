## ADDED Requirements

### Requirement: Raw provider output is captured per turn

For each provider turn that runs a CLI, the app SHALL keep a raw output record holding the first 32 KiB and the last 224 KiB of the CLI's stdout in whole lines, the last 64 KiB of its stderr, and the total bytes and lines it saw and omitted. A line that does not fit SHALL be cut with a marker saying how many bytes were dropped. Capture SHALL NOT change how the turn is read, bounded or settled; a failure inside the capture SHALL leave the turn's outcome unchanged and its record marked incomplete.

#### Scenario: A long turn keeps its start and end

- **GIVEN** a Claude turn that prints 3 MiB of stdout in 4,000 lines and then fails
- **WHEN** its raw output record is read
- **THEN** stdout holds the turn's first lines up to 32 KiB and its last lines up to 224 KiB, with a marker between them giving the omitted lines and bytes, and the totals say 3 MiB and 4,000 lines were seen.

#### Scenario: Capture fails

- **GIVEN** a turn whose capture throws while handling a line
- **WHEN** the turn finishes
- **THEN** the turn settles as it would have without capture, and its record keeps what was captured before the error and is marked incomplete.

### Requirement: Raw output is redacted where the CLI runs

Before a raw output record leaves the process that ran the CLI, the app SHALL replace secrets, base64 data and reasoning text with placeholders, keeping the rest of each line. Secrets are the session capability and secret-named environment values, matched by exact value, plus API key, `Bearer` and JSON Web Token patterns. Base64 data is any JSON string value of 2 KiB or more in base64, and its placeholder gives its size.

#### Scenario: Secrets and images are redacted

- **GIVEN** a turn whose stdout echoes an image as base64, includes a `thinking` block, and prints the session capability, and whose stderr prints a `Bearer` header
- **WHEN** its raw output record is read
- **THEN** the image data, the thinking text, the capability and the bearer value are each replaced by a placeholder, and the rest of each line is kept.

#### Scenario: Secret-named environment values

- **GIVEN** a CLI environment with a variable whose name contains `TOKEN`, `KEY`, `SECRET`, `PASSWORD` or `CREDENTIAL` and whose value is 8 characters or more, and stderr that prints that value
- **WHEN** its raw output record is read
- **THEN** the value is replaced by a placeholder naming the variable.

#### Scenario: Codex reasoning

- **GIVEN** a Codex turn whose app-server notifications include a reasoning item
- **WHEN** its raw output record is read
- **THEN** the reasoning text is replaced by a placeholder and the item's type and ID are kept.

### Requirement: VM turns carry their raw output

A VM turn's raw output record SHALL travel with its outcome, from the tool worker to its supervisor and in the guest's final frame to the coordinator, for finished and failed turns alike. Each receiver SHALL check the record's shape and limits again and SHALL drop a record that fails the check, keeping the outcome. A turn settled from the guest's journal, or reported by a guest without this field, SHALL have no record.

#### Scenario: A failed VM turn

- **GIVEN** a Claude VM tool session whose turn fails with `agent_protocol_invalid`
- **WHEN** the coordinator settles it
- **THEN** the turn's failure and its raw output record are both retained, and the record's stdout ends with the line the adapter refused.

#### Scenario: An oversized or malformed record

- **GIVEN** a guest final frame whose raw output stdout exceeds 256 KiB, or whose record has an unknown field
- **WHEN** the coordinator reads it
- **THEN** the record is dropped, the outcome and any failure are retained as before, and the turn shows as having no captured output.

#### Scenario: An older guest

- **GIVEN** a guest built before this change
- **WHEN** one of its turns finishes or fails
- **THEN** the turn settles as before, and the turn shows as having no captured output.

### Requirement: Raw output is retained for 14 days

The runner SHALL store a turn's raw output record in the same transaction that settles the turn, at most once per attempt and turn. Records SHALL be deleted 14 days after capture whatever the session's state. A deleted or never-captured record SHALL read as unavailable, never as an error.

#### Scenario: Settled turn stores its record once

- **GIVEN** a turn whose settlement is retried after a database error
- **WHEN** the settlement commits
- **THEN** exactly one raw output record exists for that attempt and turn.

#### Scenario: Old records are removed

- **GIVEN** a raw output record captured 15 days ago and one captured 2 days ago
- **WHEN** the retention sweep runs
- **THEN** the older record is deleted and the newer one is kept, and the session's failure and history are unchanged.

### Requirement: Raw output reads are scoped

The app SHALL offer two reads: an attempt's list of turns with their capture time, provider, outcome, totals and whether output is available, without the text; and one turn's redacted stdout and stderr. Both SHALL apply the same read authority as the session failure read: the retained command's actor and its full target binding. A read outside that scope, or of an unknown attempt or turn, SHALL return not found and reveal nothing.

#### Scenario: Turn list without text

- **GIVEN** an attempt with three captured turns
- **WHEN** its raw output list is read
- **THEN** it returns the three turns newest first with their metadata and no stdout or stderr text.

#### Scenario: Read outside scope

- **GIVEN** an attempt whose command belongs to another actor or target
- **WHEN** its raw output list or one of its turns is read
- **THEN** the read returns not found.

### Requirement: Raw output button

A failed session's failure section SHALL offer a Raw output button whether or not debug mode is on. With debug mode on, the session page's debug block SHALL also offer it for any session with at least one turn. Elsewhere, and on a session that has not failed while debug mode is off, the button SHALL NOT render.

#### Scenario: Failed session with debug mode off

- **GIVEN** a failed Research session and debug mode off
- **WHEN** the operator activates Raw output in its failure section
- **THEN** the dialog opens on the failed turn's stdout, with stderr one choice away, and the failure section still shows no code or ID.

#### Scenario: Running session with debug mode off

- **GIVEN** a running Examine session and debug mode off
- **WHEN** its session page and Processing row render
- **THEN** no Raw output button is shown.

### Requirement: Raw output dialog

The Raw output dialog SHALL be marked as raw output and list the attempt's turns newest first, selecting the failed turn when opened from a failure. It SHALL show the chosen turn's stdout or stderr in a monospaced, scrollable view with Copy and Download, and say where lines were omitted or values redacted, and when no output was captured or it is no longer kept. It SHALL read a turn's text only when that turn is shown, and opening or closing it SHALL NOT start a retry or change the session.

#### Scenario: Finished session in debug mode

- **GIVEN** a finished Examine session with two turns and debug mode on
- **WHEN** the operator activates Raw output on its session page
- **THEN** the dialog lists both turns, and opening the older one reads only that turn's text.

#### Scenario: Output no longer kept

- **GIVEN** a failed session whose raw output was removed by the retention sweep
- **WHEN** the operator opens Raw output
- **THEN** the dialog says the output is no longer kept, and the failure summary and recovery still show.
