## ADDED Requirements

### Requirement: Raw provider output is captured per turn

For each provider turn that starts a CLI, the app SHALL keep a raw output record of the first 32 KiB and last 224 KiB of stdout in whole lines, the last 64 KiB of stderr, and totals of what was seen and omitted, refused output included. Each omission or cut SHALL leave a marker with its size. Capture SHALL NOT change how the turn is read, bounded or settled; a capture failure SHALL only mark the record incomplete.

#### Scenario: A long turn keeps its start and end

- **GIVEN** a Claude turn that prints 3 MiB of stdout in 4,000 lines and then fails
- **WHEN** its raw output record is read
- **THEN** stdout holds the turn's first lines up to 32 KiB and its last lines up to 224 KiB, with a marker between them giving the omitted lines and bytes, and the totals say 3 MiB and 4,000 lines were seen.

#### Scenario: Output the child refuses

- **GIVEN** a turn whose CLI prints a line over the frame limit, or more output than the turn's output limit, or an unterminated line at exit
- **WHEN** the child refuses the output and the turn fails
- **THEN** the record ends with a marker saying what was refused and how many bytes, and its totals count the refused bytes.

#### Scenario: Capture fails

- **GIVEN** a turn whose capture throws while handling a line
- **WHEN** the turn finishes
- **THEN** the turn settles as it would have without capture, and its record keeps what was captured before the error and is marked incomplete.

### Requirement: Raw output is redacted where the CLI runs

Before a raw output record leaves the process that ran the CLI, the app SHALL replace secrets, base64 data and reasoning text with placeholders, keeping the rest of each line. Secrets SHALL be matched by exact value in both their plain and JSON-escaped forms, and by API key, `Bearer` and JSON Web Token patterns. A line too large or too deeply nested to inspect as JSON SHALL be redacted as text, and SHALL be replaced whole when it may hold reasoning.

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

#### Scenario: A line too large to inspect

- **GIVEN** a 1.7 MB stdout line that echoes an image and another over 256 KiB that contains a `thinking` block
- **WHEN** they are captured
- **THEN** the first is kept with its base64 run replaced by a placeholder, and the second is replaced whole by a marker giving its size.

### Requirement: Provider credentials never enter raw output

The app SHALL learn the turn's provider credentials from its authentication route before the CLI starts, and again when the record is finalized. These are the environment value, or every string of 16 characters or more in the route's credential file (Codex `auth.json`, Claude `.credentials.json`). If a route's credential file exists but can't be read or parsed, the record SHALL keep only its totals and be marked withheld.

#### Scenario: Each route's credentials are removed

- **GIVEN** synthetic credentials for Claude by subscription token and by API key, and Codex by subscription account file and by API key, and a VM tool turn on each route whose Bash tool prints them
- **WHEN** the turn settles and its record is stored, read and downloaded
- **THEN** no credential value appears in the worker frame, the stored row, the read response or the download.

#### Scenario: A refreshed token

- **GIVEN** a Codex subscription turn during which the CLI refreshes its access token and a tool prints the new one
- **WHEN** the record is finalized
- **THEN** the new token is replaced by a placeholder too.

#### Scenario: Unreadable credential file

- **GIVEN** a Codex subscription turn whose `auth.json` exists but does not parse
- **WHEN** its record is finalized
- **THEN** the record has no text, keeps its totals, and is marked withheld, and the turn's outcome is unchanged.

### Requirement: VM turns carry their raw output

A VM turn's record SHALL travel with its outcome, on the tool-worker route and on the direct guest route, for finished and failed turns alike. Each receiver SHALL check its shape and limits and drop a record that fails, keeping the outcome. A turn whose outcome is recovered from the guest's journal, or whose connection is lost or cancelled before the final frame, SHALL have no record. A guest or coordinator from before this change SHALL settle turns as before.

#### Scenario: A failed VM turn

- **GIVEN** a Claude VM tool session whose turn fails with `agent_protocol_invalid`
- **WHEN** the coordinator settles it
- **THEN** the turn's failure and its raw output record are both retained, and the record's stdout contains the line the adapter refused.

#### Scenario: An oversized or malformed record

- **GIVEN** a guest final frame whose raw output stdout exceeds its limit, or whose record has an unknown field
- **WHEN** the coordinator reads it
- **THEN** the record is dropped, the outcome and any failure are retained as before, and the turn shows no saved output.

#### Scenario: Mixed versions

- **GIVEN** a guest built before this change with a new coordinator, or a new guest with a coordinator built before it
- **WHEN** one of its turns finishes or fails
- **THEN** the turn settles as before, and the turn shows no saved output.

#### Scenario: Cancelled VM turn

- **GIVEN** a VM turn cancelled by the operator, whose connection is closed before the guest's final frame
- **WHEN** the turn settles as cancelled
- **THEN** it has no record.

### Requirement: Raw output is stored at settlement and kept 14 days

The runner SHALL store a turn's record when it settles that turn, together with the session state the turn settled to, at most once per attempt and turn. A turn that started no CLI, or whose reap is unconfirmed, SHALL have no record. A failure to store the record SHALL NOT affect the settlement. Records SHALL be unreadable 14 days after capture and deleted by a sweep. Application archives SHALL NOT contain them.

#### Scenario: Settled turn stores its record once

- **GIVEN** a turn whose settlement is retried after a database error
- **WHEN** the settlement commits
- **THEN** exactly one raw output record exists for that attempt and turn.

#### Scenario: The store fails

- **GIVEN** a turn whose record the database refuses
- **WHEN** the turn settles
- **THEN** the outcome, capability revocation and slot release commit, and the turn shows no saved output.

#### Scenario: Records from turns that timed out or were cancelled

- **GIVEN** a host turn cancelled by the operator after its CLI printed output, and a host turn requeued after its CLI started but timed out before admission
- **WHEN** each settles
- **THEN** each turn's record is stored with the state it settled to, though the error it settled with replaced the provider's.

#### Scenario: Turns that never ran a CLI

- **GIVEN** a turn put back on the queue because no capacity was free, a turn on a retired profile, and a turn left with an unconfirmed reap
- **WHEN** each is handled
- **THEN** none of them has a record.

#### Scenario: Old records

- **GIVEN** a raw output record captured 15 days ago that the sweep has not yet reached, and one captured 2 days ago
- **WHEN** both are read, and the sweep then runs
- **THEN** the older one reads as unavailable before the sweep and is deleted by it, the newer one is kept, and the session's failure and history are unchanged.

#### Scenario: Application archive

- **GIVEN** a database holding raw output records
- **WHEN** an application archive is made and restored
- **THEN** the restored database has the table and no records.

### Requirement: Raw output reads are scoped

The app SHALL offer an attempt's list of turns, newest first and at most 50, each with whether output is available and, when it is, its capture time, provider, settled state and totals, without text. It SHALL also offer one turn's redacted stdout and stderr. A turn that exists without a readable record SHALL read as unavailable, with no reason given. Both reads SHALL apply the session failure read's authority, and a read outside it, or of an unknown attempt or turn, SHALL return not found.

#### Scenario: Turn list without text

- **GIVEN** an attempt with three turns, two with records and one without
- **WHEN** its raw output list is read
- **THEN** it returns the three turns newest first, two available with their metadata and one unavailable, and no stdout or stderr text.

#### Scenario: Legacy attempt

- **GIVEN** an attempt whose turns all ran before this change
- **WHEN** its list and one of its turns are read
- **THEN** every turn reads as unavailable, and neither read is an error.

#### Scenario: Unknown turn or read outside scope

- **GIVEN** an attempt with two turns whose command belongs to the caller, and another attempt whose command belongs to another actor or target
- **WHEN** turn 3 of the first, or any part of the second, is read
- **THEN** the read returns not found.

### Requirement: Raw output button

A failed session SHALL offer a Raw output button wherever its failure is summarized: Agents page rows, Processing rows, the session drawer and the session page. The button SHALL show whether or not debug mode is on, without expanding Failure details, and even when the diagnostic can't be read. With debug mode on, the session page SHALL offer it for every session.

#### Scenario: Failed session with debug mode off

- **GIVEN** a failed Research session and debug mode off
- **WHEN** its Agents page row shows collapsed and the operator activates Raw output
- **THEN** the dialog opens on the newest failed turn's stdout, with stderr one choice away, and the row still shows no code or ID.

#### Scenario: Diagnostic can't be read

- **GIVEN** a failed session whose failure details read fails
- **WHEN** its Processing row shows
- **THEN** the Raw output button still shows and opens the dialog.

#### Scenario: Running session with debug mode off

- **GIVEN** a running Examine session and debug mode off
- **WHEN** its session page and Processing row render
- **THEN** no Raw output button is shown.

### Requirement: Raw output dialog

The Raw output dialog SHALL be marked as raw output and list the attempt's turns newest first, selecting the newest failed turn when opened from a failure. It SHALL show the chosen turn's stdout or stderr monospaced and scrollable, with Copy and Download. It SHALL note omitted, redacted and withheld output, and turns with no saved output. It SHALL read a turn's text only when shown, keep it in memory only while open, and change nothing in the session.

#### Scenario: Finished session in debug mode

- **GIVEN** a finished Examine session with two turns and debug mode on
- **WHEN** the operator activates Raw output on its session page
- **THEN** the dialog lists both turns, and opening the older one reads only that turn's text.

#### Scenario: No saved output

- **GIVEN** a failed session whose raw output is older than 14 days
- **WHEN** the operator opens Raw output
- **THEN** the dialog says no output is saved for the turn, and the failure summary and recovery still show.

#### Scenario: Debug mode turned off while open

- **GIVEN** the dialog opened from a finished session in debug mode
- **WHEN** debug mode is turned off
- **THEN** the dialog closes, its text is discarded, and the button is no longer shown.

## MODIFIED Requirements

### Requirement: Categorized failures with diagnostic disclosure

Processing and session history SHALL display a failure category, an actionable summary and its recovery guidance. The failure summary read SHALL carry the recovery guidance, so showing it needs no details read.

**Show details.** When debug mode is on, they SHALL also offer an accessible Show details button. It reads the details on demand and shows them as a debug-marked panel. With debug mode off, the button and the diagnostic panel SHALL NOT render, and no details read is made.

**Raw output.** A failed session's Raw output button is separate from Show details and follows the Raw output button requirement; what it opens is not part of the diagnostic.

**Retained details.** Details SHALL retain safe technical context across reloads, obey session read scope and exclude sensitive data before persistence, whatever the debug mode.

**Provider errors.** When a provider ends a turn with a structured error, the details SHALL include the provider's error kind from a fixed list, its result type and HTTP status when it gives them, and never the provider's message text.

**Legacy and unknown failures.** These SHALL identify unavailable information without inventing a cause or retry guarantee.

#### Scenario: Operator inspects a failed session

- **GIVEN** a failed provider turn and debug mode on
- **WHEN** the operator opens its Processing view or session-history entry and activates Show details
- **THEN** a readable diagnostic panel opens with category, stage, stable error code, timestamp, session/attempt and correlation IDs, bounded safe causes, provider/model/version when known, and recovery guidance; closing it preserves the current selection and drafts, and disclosure never starts a retry.

#### Scenario: Failed session with debug mode off

- **GIVEN** a failed provider turn and debug mode off
- **WHEN** the operator opens its Processing view or session-history entry
- **THEN** the category, summary, recovery guidance and a Raw output button are shown, no Show details button, error code or ID is present outside the Raw output dialog, and no failure details request is sent

#### Scenario: Provider reports why a turn failed

- **GIVEN** debug mode on, and a Claude turn whose assistant message carries the error kind `invalid_request` and whose result type is `error_during_execution` with HTTP status 529, or a Codex turn that fails with `contextWindowExceeded` or with `httpConnectionFailed` and HTTP status 503
- **WHEN** the failure is retained and its details are opened
- **THEN** the panel shows `agent_turn_failed` with the provider error kind, and the result type or HTTP status where given. No provider message text is stored or shown. A Codex error it is retrying does not end the turn, and an expired Claude subscription keeps the kind `authentication_failed` with its login failure; the turn ends at that message, so no result type or status follows it.

#### Scenario: Unrecognized provider error kind

- **GIVEN** a provider error kind, result type or HTTP status outside its fixed list or range
- **WHEN** the failure is retained
- **THEN** each field is checked on its own: an unlisted kind is recorded as `unknown`, an unlisted result type or out-of-range status as null, and a listed value beside them is kept. The unrecognized value is not stored.

#### Scenario: Legacy and unknown failures

- **GIVEN** an older failed session with no retained diagnostics, or an unclassified failure
- **WHEN** its details are opened
- **THEN** the UI shows unavailable legacy details or an Unknown category with the available correlation context, without claiming the failure is retryable.

#### Scenario: Sensitive or cross-session diagnostics

- **GIVEN** an exception containing a secret or a details request outside the caller's scope
- **WHEN** diagnostics are retained or read
- **THEN** credentials, capabilities, connection strings, private paths, raw prompts and evidence payloads are excluded before persistence; debug text and stacks are sanitized and bounded, raw exceptions are never exposed, and unauthorized reads reveal no diagnostic record.
