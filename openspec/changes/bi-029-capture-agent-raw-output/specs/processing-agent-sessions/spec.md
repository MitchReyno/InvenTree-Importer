## ADDED Requirements

### Requirement: Raw provider output is captured per turn

For each provider turn that starts a CLI and whose settlement finalizes its capture ("Raw output is stored at settlement and kept 14 days" says when), the app SHALL build a raw output record: at most 64 KiB of stdout's opening lines and 512 KiB of its newest, with one marker between them giving the lines and bytes left out; the last 64 KiB of the stderr it kept; totals; a marker for each stdout refusal; and a marker wherever text is cut or kept only as its size. The opening lines are chosen while the CLI runs, as those whose sizes as captured fit 64 KiB together, a line over the 1 MiB step limit counting as its size marker; once the record is built, the ones that fit 64 KiB stay in the head, the first cut with a marker if it alone does not, and the rest become candidates for the newest lines. While the CLI runs, only the newest 8,192 lines after the head SHALL be held as candidates, so a tail of short lines can stop at that count before it fills 512 KiB. The head, tail and stderr budgets SHALL count the kept text as the bytes it adds to the stored record, its JSON-escaped UTF-8 length, after the last check and with every marker, so a record's stored size is bounded whatever its text; the live head counts bytes as captured. Stderr SHALL be kept only until the child refuses output (it fails, or stderr passes 128 KiB) or the capture cutoff passes; stderr read after that is counted in the totals only. When the turn ends the child early (an adapter refusal reaps it), stderr the child prints while it exits is still captured, and a secret it cuts off partway is cut, not kept. A turn SHALL have no record when its CLI fails to spawn, its capture time has run out, or raw output is off for the worker. Capture SHALL NOT change how the turn is read or what it settles to. Whether a turn captures is decided once, before its CLI starts. While the CLI runs, capture SHALL only copy and count its output. Parsing and redacting the record SHALL run once the turn's outcome is fixed (on the host, after settlement; on a VM, after the guest or tool worker sends its terminal frame), in units of bounded size, so it can delay other work by at most one unit at a time. A capture failure while the turn runs SHALL leave a record marked incomplete that keeps its totals, keeps the stdout lines captured before the failure only as size markers, and keeps nothing read after it; a turn whose finalization fails, misses its wait or reaches the capture cutoff SHALL have no record. Text and markers SHALL appear only on the routes that keep text (see "Provider credentials never enter raw output"); on any other route the record keeps its totals and flags only, and the scenarios below describe its totals.

#### Scenario: No record without a confirmed start or capture time

- **GIVEN** a turn whose CLI fails to spawn, and a VM turn whose capture cutoff has passed, or was never sent by an older coordinator, when its CLI closes
- **WHEN** each turn settles
- **THEN** each keeps its existing outcome and has no record.

#### Scenario: A CLI that starts but prints nothing

- **GIVEN** a Codex VM turn on an API key whose CLI spawns but writes no stdout before it fails
- **WHEN** the turn settles
- **THEN** it keeps its existing outcome, and its record holds no stdout text and totals of zero stdout lines.

#### Scenario: A long turn keeps its start and end

- **GIVEN** a Claude VM tool turn, under the tool-session output limits, whose stdout is 3 MiB in 4,000 lines of plain tool output text, which no rule shortens, and which then fails
- **WHEN** its raw output record is read
- **THEN** stdout holds the turn's first lines up to 64 KiB and its last lines up to 512 KiB, with one marker between them giving the omitted lines and bytes, and the totals say 3 MiB and 4,000 lines were read.

#### Scenario: A first line larger than the head

- **GIVEN** a host turn whose first stdout line is 70 KiB, followed by more short lines of tool output text than the 512 KiB tail holds once rendered
- **WHEN** its raw output record is read
- **THEN** stdout has no opening lines and starts with the marker giving the lines and bytes left out, followed by the newest lines.

#### Scenario: An oversized frame at the start

- **GIVEN** a Claude VM tool turn whose first stdout line is a 1.5 MiB image echo, followed by short lines
- **WHEN** its raw output record is read
- **THEN** stdout opens with that line's size marker and keeps the short lines after it in the head, as far as they fit.

#### Scenario: Escaped text is counted as stored

- **GIVEN** a turn whose newest stdout lines are numbered, valid provider frames whose tool output is mostly escaped control characters, so their rendered lines fit 512 KiB but their stored form does not, where only the stored-byte budget limits the tail: each line's stored form, with its separator, fits 512 KiB less the 256 bytes kept for markers on its own, the lines that fit number fewer than the 8,192 held after the head, and the work and walk limits are not reached
- **WHEN** its raw output record is stored
- **THEN** the tail keeps exactly the newest lines whose stored form fits 512 KiB less the 256 bytes it keeps for its markers, by number, and the stored stdout is at most 576 KiB.

#### Scenario: Stdout that spends the work budget

- **GIVEN** a Claude VM tool turn whose newest stdout lines are a dozen 900 KiB image echoes, and whose stderr is numbered plain-text lines that stay over 64 KiB after redaction
- **WHEN** its raw output record is read
- **THEN** stderr holds its newest lines with a marker giving the bytes left out, the two together within 64 KiB, however much work the stdout lines took.

#### Scenario: Output the child refuses

- **GIVEN** a host turn under the default limits whose CLI prints a line over the frame limit or passes the output limit partway through a chunk, and a Claude VM tool turn whose consumer falls behind until the queued-byte limit is passed
- **WHEN** the child refuses the output and the turn fails
- **THEN** the record holds a marker saying what was refused, its totals count the refused bytes and the rest of that chunk as refused, and output read after the failure is counted, not kept.

#### Scenario: Stderr over its limit and a partial line at refusal

- **GIVEN** a host turn whose CLI has printed half a stdout line when its stderr passes 128 KiB
- **WHEN** the child refuses the output and the turn fails
- **THEN** the record's stderr totals count the refused stderr bytes, and its stdout totals count the buffered half line as refused, with a marker.

#### Scenario: Unterminated last line

- **GIVEN** a turn that has not failed whose CLI exits after printing a last line with no newline
- **WHEN** the turn ends however `AgentChild` reports it
- **THEN** the record holds a marker giving the unterminated line's size, and the turn's outcome is the same as without capture.

#### Scenario: Capture fails

- **GIVEN** a turn whose capture throws while handling a line, and whose CLI then prints more stdout and stderr
- **WHEN** the turn finishes
- **THEN** the turn settles as it would have without capture, and its record is marked incomplete and keeps its totals, with the stdout lines captured before the error kept only as size markers and nothing from the output printed after it.

### Requirement: Raw output is redacted where the CLI runs

Before a raw output record leaves the process that ran the CLI, the app SHALL replace secrets, base64 data and encrypted reasoning with placeholders, and SHALL keep the provider's readable reasoning as text, wherever it appears. In stdout, the app SHALL look for JSON printed inside a string with a bounded scan for balanced candidates, parse each candidate up to four levels deep, redact its strings the same way and re-serialize it if anything in it changed; JSON nested deeper is redacted as text. A string whose candidates exceed the scan's restart, attempt or size limits, or whose candidate the remaining work budget can't parse or re-serialize, keeps only its size, and the frame's other values are kept; a frame whose walk itself the work budget refuses keeps only its size as a whole ("A line that can't be inspected safely"). Stderr is redacted as text and not searched for JSON. The app SHALL also keep streamed fragments in the provider's own stream events and any string over 256 KiB only as their size, cut control replies to the fields the recorder reviews, show home directories as `~`, and keep strings with their `\uXXXX` and `\/` escapes undone. Streamed fragments are Claude text, thinking and tool-input deltas, and Codex agent message, plan, reasoning, command output and file change deltas; the completed item carries the whole text. Encrypted reasoning is a Claude thinking block's `signature`, a `redacted_thinking` block's `data` and a `signature_delta`'s `signature`, where Claude's protocol carries reasoning: an `assistant` message's `message.content[]`, and a `stream_event`'s `event.content_block` on `content_block_start` and `event.delta` on `content_block_delta`; each SHALL become a marker giving its size. Codex app-server reasoning items carry no encrypted reasoning; Codex's raw response notifications, which the app does not request, are an unrecognized layout. The same shapes anywhere else, such as a tool result or a tool call's input, are ordinary text. Secrets SHALL be matched by exact value (plain, JSON-escaped and with escapes undone), by the `sk-` pattern (`sk-` followed by 16 or more letters, digits, `_` or `-`, wherever it starts, so a word that happens to contain one is redacted too), and by `Bearer` and JSON Web Token patterns. Base64 data is a run of 2,048 or more base64 or base64url characters with no break in it. A stdout line SHALL keep text only when its frame has a recognized provider layout and was walked within limits; otherwise only a size marker. A kept line that still holds a 10-character piece of a known value outside a key's public prefix, or a credential pattern, in any form the recorder reads SHALL keep only its size. These rules apply on the routes that keep text (see "Provider credentials never enter raw output"); on any other route the record keeps no text at all.

#### Scenario: A Bearer word is redacted with everything in its reach

- **GIVEN** a turn whose output prints `Bearer`, in any letter case, followed by colour codes, escapes or other formatting and then a token not known to the app
- **WHEN** its raw output record is read
- **THEN** the word, the next 64 characters, any further whitespace, escapes and colour codes, and the token they lead to, through to the next whitespace, are replaced by one placeholder; a string escaped more than four layers deep is kept only as its size, and past 32 layers of quoting everything from the word on is dropped; no `bearer` remains in the record.

#### Scenario: Secrets and images are redacted

- **GIVEN** a turn whose stdout echoes an image as base64, includes a `thinking` block with its signature, and prints the session capability, and whose stderr prints a `Bearer` header
- **WHEN** its raw output record is read
- **THEN** the image data, the signature and the capability are each replaced by a placeholder, the `Bearer` word and its value are replaced by one placeholder, the thinking text is kept, and the rest of each line beyond that reach is kept, with the changes this requirement lists.

#### Scenario: Secret-named environment values

- **GIVEN** a CLI environment with a variable whose name contains `TOKEN`, `KEY`, `SECRET`, `PASSWORD` or `CREDENTIAL` and whose value is 8 characters or more, and stderr that prints that value
- **WHEN** its raw output record is read
- **THEN** the value is replaced by a placeholder naming the variable.

#### Scenario: Claude reasoning

- **GIVEN** a Claude turn on an API key whose stdout includes a `thinking` block with its signature, a `redacted_thinking` block, and stream events carrying `thinking_delta` and `signature_delta`
- **WHEN** its raw output record is read
- **THEN** the thinking text is kept, the signature, the redacted data and the signature delta are each replaced by a marker giving their size, and each thinking delta is kept only as its size.

#### Scenario: Codex reasoning

- **GIVEN** a Codex turn on an API key whose app-server item notifications, and the turn notifications that carry those items, include a reasoning item with `summary` and `content` strings, and whose `item/reasoning/summaryTextDelta` and `item/reasoning/textDelta` notifications carry deltas
- **WHEN** its raw output record is read
- **THEN** the summary and content text is kept, each delta is kept only as its size, and each item's type and ID are kept.

#### Scenario: Secrets inside reasoning

- **GIVEN** a turn whose `thinking` text and a Codex reasoning summary each quote a known secret value and a `Bearer` token
- **WHEN** its raw output record is read
- **THEN** the value and the `Bearer` word with its reach are each replaced by a placeholder, and the rest of the reasoning is kept.

#### Scenario: A secret inside nested JSON

- **GIVEN** a tool that prints JSON holding another JSON document as a string, two and three levels deep, whose innermost value is a known secret containing `"` and `\`, beside an ordinary field
- **WHEN** its raw output record is read
- **THEN** each copy of the secret is replaced by a placeholder and the ordinary field is kept; the same holds for a `Bearer` token, whose placeholder stays inside its own string, and for a base64 image whose `/` characters are escaped at each level.

#### Scenario: A reasoning-shaped tool result

- **GIVEN** a Codex turn whose MCP tool returns a structured result holding an object with `type` `reasoning` and an `encrypted_content` string, a Claude tool call whose input holds a `redacted_thinking`-shaped object, and a real Claude `redacted_thinking` block
- **WHEN** its raw output record is read
- **THEN** the tool result's and the tool input's strings are kept, and only the real block's data is replaced by a marker giving its size; a `thinking_delta`-shaped object inside a tool result likewise keeps its text.

#### Scenario: A quoted Codex rollout

- **GIVEN** a turn whose reply or tool output quotes lines of a Codex rollout file holding `agent_reasoning` or `agent_reasoning_raw_content` events, their deltas, a `Reasoning` turn item with `summary_text` and `raw_content`, or a `reasoning` item with its summary and content parts
- **WHEN** its raw output record is read
- **THEN** those lines are kept as the reply or tool output they appear in, cut short or not, with the changes this requirement lists.

#### Scenario: A line that can't be inspected safely

- **GIVEN** a Claude VM tool turn whose stdout has a 1.7 MB image echo line and then an accepted frame with more than 100,000 values, and two other turns that each end on a line the parser refuses, one nested too deep and one not valid JSON
- **WHEN** they are captured
- **THEN** the image line, being over the 1 MiB step limit, the wide frame and each refused line are kept only as a marker giving their size.

#### Scenario: A small image echo

- **GIVEN** a Claude VM tool turn whose stdout ends with a recognized frame carrying a 200 KiB base64 image
- **WHEN** it is captured
- **THEN** the frame is kept with its other fields and the base64 replaced by a placeholder.

#### Scenario: An unrecognized frame layout

- **GIVEN** a Codex turn whose app-server sends a notification method the recorder does not recognize
- **WHEN** it is captured
- **THEN** the line is kept only as a fixed marker giving its size, and nothing from its method name is kept.

#### Scenario: Tool output is kept as tool output

- **GIVEN** a tool result whose text is an ordinary file's contents, including JSON cut short partway through
- **WHEN** it is captured
- **THEN** the text is kept, with the changes this requirement lists.

#### Scenario: Reasoning inside tool output

- **GIVEN** a Claude VM tool turn whose shell tool prints lines of the agent's own transcript containing `thinking` blocks, and another tool result holding a file with JSON shaped like a reasoning block
- **WHEN** they are captured
- **THEN** in both, the reasoning is kept as tool output, with the changes this requirement lists; a signature in it is kept unless it is a base64 run of 2,048 characters or more.

#### Scenario: Plain-text transcript excerpt in tool output

- **GIVEN** a Claude VM tool turn whose shell tool prints a reasoning passage from the agent's transcript as plain text, without its JSON wrapper
- **WHEN** it is captured
- **THEN** the text is kept, with the changes this requirement lists.

### Requirement: Provider credentials never enter raw output

The app SHALL keep text only on these routes: Claude VM subscription, and an API key from the CLI's environment, on the host or a direct VM guest. On the Claude VM route, it SHALL redact the turn's token, from its environment and from the token version mounted for the turn (read at turn start and again at finalization), and every `sk-ant-` token by pattern; the pattern is what covers a token saved during the turn. On any other route, including Codex subscription, host subscription and any route it does not recognize, the record SHALL keep only its totals and be marked withheld.

#### Scenario: Supported routes, checked with canaries

- **GIVEN** a fake CLI that prints inert canary credentials on stdout and stderr, run as a Claude VM tool turn with a subscription token, and as a host turn with each provider's API key
- **WHEN** each turn settles and its record is stored, read and downloaded
- **THEN** no canary appears in a worker frame for the VM turn, nor in any stored row, read response or download, and the turns' other text is kept.

#### Scenario: Claude token saved during a turn

- **GIVEN** a Claude VM tool turn during which the operator saves two new `sk-ant-` tokens one after the other, and a tool that prints each token it can read
- **WHEN** the record is finalized, stored and read
- **THEN** none of the three tokens appears in the worker frame, the stored row or the read response.

#### Scenario: The credential store can't be read at the end

- **GIVEN** a Claude VM tool turn whose credential store read throws, and another whose read stalls, when the record is finalized well before the capture cutoff
- **WHEN** the turn finishes, and in a second case fails
- **THEN** each turn settles as it would have, and its record is redacted with the tokens already known and the patterns, and marked incomplete.

#### Scenario: Routes without fixed credentials

- **GIVEN** a Codex VM subscription turn whose account file holds an opaque canary token, and a host turn on a subscription route
- **WHEN** each record is finalized, stored and read
- **THEN** each record has no text, keeps its totals and is marked withheld, the canary appears nowhere, and each turn's outcome is unchanged.

### Requirement: VM turns carry their raw output

A VM turn's record SHALL follow its unchanged terminal frame as a separate trailing frame, on both VM routes, for finished and failed turns. The outcome SHALL come from the terminal frame alone; each receiver SHALL wait at most 500 ms, and never past the capture cutoff, for the trailing frame, and SHALL drop a late, unreadable, invalid or oversized record, or one with text on a route that keeps none. A record's budgets SHALL keep its serialized size within the 4 MiB frame limit whatever its text. In the scenarios below, a record retained is one that arrived within the wait and that storage accepted. A journal-recovered turn SHALL have no record, nor SHALL a turn whose connection either side closes, or that is lost or cancelled, before the receiver reads its final frame, including a turn the coordinator fails after dispatch.

#### Scenario: A failed VM tool turn

- **GIVEN** a Claude VM tool session whose turn fails because the adapter refuses a frame of a recognized layout that it does not expect at that point
- **WHEN** the coordinator settles it
- **THEN** the turn's failure and its raw output record are both retained, and the record's stdout contains the frame the adapter refused.

#### Scenario: A direct guest turn

- **GIVEN** a VM turn that runs on the guest without a tool worker and finishes
- **WHEN** the coordinator settles it
- **THEN** its record is retained.

#### Scenario: A record at every limit

- **GIVEN** a Claude VM tool turn whose stdout head, stdout tail and stderr are each filled to their budget with control characters
- **WHEN** the tool worker sends the turn's outcome and record
- **THEN** the record fits the frame and, when it arrives within the receivers' wait, is retained.

#### Scenario: A record that would break the frame

- **GIVEN** a tool worker or guest whose record fails its schema or would exceed the frame limit, and another whose trailing record frame is stalled by the relay until the capture cutoff
- **WHEN** each sends the turn's outcome
- **THEN** each outcome settles from its terminal frame as it would have, and the turn shows no saved output.

#### Scenario: An invalid trailing record

- **GIVEN** a valid terminal frame followed by a trailing record frame whose stdout exceeds its limit, or whose record has an unknown field
- **WHEN** the coordinator reads it
- **THEN** the record is dropped, the outcome and any failure are retained as before, and the turn shows no saved output.

#### Scenario: Mixed versions

- **GIVEN** a guest built before raw output capture with a new coordinator, or a new guest with a coordinator built before it
- **WHEN** one of its turns finishes or fails
- **THEN** the turn settles as before, and the turn shows no saved output.

#### Scenario: Guest and coordinator with different budgets

- **GIVEN** a guest whose record uses the 512 KiB tail, sent to a coordinator that still checks stdout text at 256 KiB of UTF-8, and a guest with the older limit of 256 KiB of UTF-8 stdout text sent to a coordinator with the new budgets
- **WHEN** each turn finishes
- **THEN** the first record is dropped if its stdout passes the older limit and retained otherwise, the second is retained whatever its text, and each turn settles from its terminal frame.

#### Scenario: Cancelled VM turn

- **GIVEN** a VM turn cancelled by the operator, whose connection is closed before the guest's final frame
- **WHEN** the turn settles as cancelled
- **THEN** it has no record.

### Requirement: Raw output is stored at settlement and kept 14 days

The runner SHALL store a turn's record in a transaction of its own after that turn's settlement commits, with the state the turn settled to, at most once per attempt and turn. A turn that started no CLI, whose reap is unconfirmed, or whose settlement no longer owns the turn SHALL have no record. The worker SHALL store and sweep only through one raw output connection opened at startup, when the role, database and server have room for it. It SHALL store records only when a startup check on that connection finds that the database can't log a bound value; otherwise it SHALL store none, and still sweep while that connection stays open. If that connection can't be opened, or is lost, storage and the sweep SHALL stop until the worker restarts. A store or sweep whose statement fails or is cut, as behind a lock, SHALL lose only that record or run, provided any cancel request sent is confirmed ended and the connection then rolls back within a bound. Otherwise the connection is lost. Storing the record SHALL NOT delay or change the settlement, and the turn SHALL NOT wait for it; when the store cannot keep up, is behind a lock or the worker is shutting down, the record MAY be lost. A record SHALL read as unavailable 14 days after capture, and an hourly sweep SHALL delete it after that; application archives SHALL NOT contain records.

#### Scenario: Each settled state stores its record

- **GIVEN** host turns that settle as `finished`, `waiting_input`, `queued` for pending input, `failed`, `interrupted`, `waiting_for_login`, `resume_unavailable` and `cancelled`
- **WHEN** each settles, with the writer free
- **THEN** each stores one record with the state it settled to.

#### Scenario: The writer is full or stopping

- **GIVEN** a turn that settles while the writer already holds its limit of records, or while the worker shuts down
- **WHEN** the turn settles
- **THEN** its settlement commits unchanged and the turn returns without waiting, and it may have no record.

#### Scenario: A settlement replayed after a fence refusal

- **GIVEN** a turn whose settlement is refused by the supervisor fence and replayed
- **WHEN** the replay commits
- **THEN** exactly one raw output record exists for that attempt and turn.

#### Scenario: The store fails

- **GIVEN** a turn whose record the database refuses
- **WHEN** the turn settles
- **THEN** the outcome, capability revocation and slot release commit, and the turn shows no saved output.

#### Scenario: A backup holds the table

- **GIVEN** a running worker, and a backup whose share lock on the raw output table outlasts a store's and a sweep's lock waits
- **WHEN** a turn's store and a sweep run behind the lock, and the backup then finishes
- **THEN** the turn settles as it would have, that store's record is lost, the sweep's run ends without deleting, and later stores and sweeps work on the same connection without a restart.

#### Scenario: A later claim moves past the turn first

- **GIVEN** a settled turn whose session a later claim has moved to its next turn before the record is stored
- **WHEN** the runner stores the record
- **THEN** the record is stored under the earlier turn, the one that ran, and the claim does not wait for it.

#### Scenario: A turn that timed out before admission or was cancelled

- **GIVEN** a host turn cancelled by the operator after its CLI printed output, and a host turn requeued after its CLI started but timed out before admission
- **WHEN** each settles
- **THEN** each turn's record is stored with the state it settled to, though the error it settled with replaced the provider's.

#### Scenario: Turns with no record

- **GIVEN** a turn put back on the queue because no capacity was free, a turn whose CLI executable is missing, a Codex VM turn whose launch wrapper finds the account lock held, a turn on a retired profile, a turn left with an unconfirmed reap, and a stale settlement whose slot was already released
- **WHEN** each is handled
- **THEN** none of them has a record.

#### Scenario: Storage cap

- **GIVEN** a raw output table already holding its cap of 5,000 records
- **WHEN** another turn settles, and later the sweep deletes expired records and a further turn settles
- **THEN** the first turn settles as it would have with no record stored and a fixed event saying the cap was reached, and the later turn's record is stored.

#### Scenario: The database could log stored values

- **GIVEN** a worker whose coordinator role still has a parameter-logging limit other than `0`
- **WHEN** it starts, turns settle and the sweep runs
- **THEN** it logs `raw_output_logging_unsafe`, stores no record, settles each turn as it would have, and, while its raw output connection stays open, still deletes expired records.

#### Scenario: Sweep backlog

- **GIVEN** a seeded backlog of expired records larger than one run's budget
- **WHEN** the sweep runs
- **THEN** each run deletes at most its budget and stops at shutdown, and later runs clear the rest, unless raw output has stopped for the worker. Reads still treat expired records as unavailable either way.

#### Scenario: Old records are swept

- **GIVEN** a raw output record captured 15 days ago and one captured 2 days ago
- **WHEN** the sweep runs as the runner role
- **THEN** the older one is deleted and the newer one is kept, and the session's failure and history are unchanged.

#### Scenario: Application archive

- **GIVEN** a database holding raw output records
- **WHEN** an application archive is made and restored
- **THEN** the restored database has the table and no records.

### Requirement: Raw output reads are scoped

The app SHALL offer an attempt's turn list, newest first and at most 50, with each turn's availability and, when available, its capture metadata but no text; and one turn's redacted stdout and stderr. A turn without a record captured in the last 14 days SHALL read as unavailable, with no reason. Both reads SHALL apply the session failure read's authority; a read outside it, or of an unknown attempt or turn, SHALL return not found.

#### Scenario: Turn list without text

- **GIVEN** an attempt with three turns, two with records and one without
- **WHEN** its raw output list is read
- **THEN** it returns the three turns newest first, two available with their metadata and one unavailable, and no stdout or stderr text.

#### Scenario: Expired before the sweep

- **GIVEN** a record captured 15 days ago that the sweep has not yet deleted
- **WHEN** its list and turn are read
- **THEN** the turn reads as unavailable.

#### Scenario: Legacy attempt

- **GIVEN** an attempt whose turns all ran before this change
- **WHEN** its list and one of its turns are read
- **THEN** every turn reads as unavailable, and neither read is an error.

#### Scenario: Unknown turn or read outside scope

- **GIVEN** an attempt with two turns whose command belongs to the caller, and another attempt whose command belongs to another actor or target
- **WHEN** turn 3 of the first, or any part of the second, is read
- **THEN** the read returns not found.

### Requirement: Raw output button

A failed attempt SHALL offer a Raw output button for that attempt wherever its failure is summarized: Agents page rows, Processing rows, the session drawer, the session page header and each failed earlier attempt on the session page. The button SHALL show whether or not debug mode is on, without expanding Failure details, and even when the diagnostic can't be read. With debug mode on, the session page header SHALL offer it for every session's current attempt.

#### Scenario: Failed session with debug mode off

- **GIVEN** a failed Research session and debug mode off
- **WHEN** its Agents page row shows collapsed and the operator activates Raw output
- **THEN** the dialog opens for its current attempt, and the row still shows no code or ID.

#### Scenario: An earlier failed attempt

- **GIVEN** a session whose first attempt failed and which was started fresh
- **WHEN** the operator activates Raw output on the first attempt's divider on the session page
- **THEN** the dialog lists the first attempt's turns, not the current attempt's.

#### Scenario: Diagnostic can't be read

- **GIVEN** a failed session whose failure details read fails
- **WHEN** its Processing row shows
- **THEN** the Raw output button still shows and opens the dialog.

#### Scenario: Running session with debug mode off

- **GIVEN** a running Examine session and debug mode off
- **WHEN** its session page and Processing row render
- **THEN** no Raw output button is shown.

### Requirement: Raw output dialog

The Raw output dialog SHALL be marked as raw output and list the attempt's newest 50 turns, saying when there are more; from a failure it SHALL select that failure's turn, else the newest turn. It SHALL show a turn's stdout or stderr with Copy and Download and notes on omitted, redacted, withheld and unsaved output, read text only when shown, keep it only while open, and change nothing.

#### Scenario: Finished session in debug mode

- **GIVEN** a finished Examine session with two turns and debug mode on
- **WHEN** the operator activates Raw output on its session page
- **THEN** the dialog lists both turns, and opening the older one reads only that turn's text.

#### Scenario: The failure's turn has no record

- **GIVEN** an attempt whose turn 3 settled `interrupted` with a retained diagnostic and its record dropped
- **WHEN** the operator opens Raw output from that failure, and again after the attempt is resumed and turn 4 finishes
- **THEN** the first time the list gives `failure_turn` 3 and the dialog selects turn 3 and says no output is saved for it; the second time the list has no `failure_turn` and the dialog selects turn 4.

#### Scenario: Failed turn with no saved output

- **GIVEN** a failed attempt whose only turn's record is older than 14 days
- **WHEN** the operator opens Raw output from its failure
- **THEN** the dialog selects that turn and says no output is saved for it, and the failure summary and recovery still show.

#### Scenario: More than 50 turns

- **GIVEN** an attempt with 51 turns
- **WHEN** the operator opens Raw output
- **THEN** the dialog lists the newest 50 and says older turns are not shown.

#### Scenario: Session with no turns

- **GIVEN** a queued session that has not run a turn, and debug mode on
- **WHEN** the operator opens Raw output from its session page
- **THEN** the dialog says the session has no turns yet.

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

**Refused tools.** When a Codex turn ends because it used a tool or sent a request the session doesn't allow, the details SHALL include whether it was an item or a request, and its type from a fixed list. For an MCP tool call they SHALL also include the server and tool, each from a fixed list. An unlisted type, server or tool SHALL be recorded as `unknown`, and the name itself, the call's arguments and its result SHALL NOT be stored in the diagnostic. A build that doesn't know the field SHALL get the details without it.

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
- **THEN** the panel shows `agent_turn_failed` with the provider error kind, and the result type or HTTP status where given. No provider message text is stored in the diagnostic or shown in its panel. A Codex error it is retrying does not end the turn, and an expired Claude subscription keeps the kind `authentication_failed` with its login failure; the turn ends at that message, so no result type or status follows it.

#### Scenario: Provider message text in raw output

- **GIVEN** a Claude VM subscription turn that fails with error kind `rate_limit` and the assistant message "quota canary-7f3a exceeded for token CANARY_SECRET", where `CANARY_SECRET` is an inert canary among the turn's known values, and debug mode on
- **WHEN** the operator opens Show details and then Raw output
- **THEN** the diagnostic panel shows `rate_limit` and never the message, and the Raw output dialog shows the error frame with "quota canary-7f3a exceeded for token" and the canary replaced by a placeholder.

#### Scenario: Unrecognized provider error kind

- **GIVEN** a provider error kind, result type or HTTP status outside its fixed list or range
- **WHEN** the failure is retained
- **THEN** each field is checked on its own: an unlisted kind is recorded as `unknown`, an unlisted result type or out-of-range status as null, and a listed value beside them is kept. The unrecognized value is not stored.

#### Scenario: Codex turn refused for a tool

- **GIVEN** debug mode on, and a Codex turn that ended for a read_mcp_resource call on the intake server, for a command on the host, or for a call to a server and tool the lists don't have
- **WHEN** the operator opens Show details
- **THEN** the panel shows `agent_tool_refused` with, in turn, the item type `mcpToolCall`, server `intake` and tool `read_mcp_resource`; the item type `commandExecution` alone; and `mcpToolCall` with server and tool `unknown`

#### Scenario: Legacy and unknown failures

- **GIVEN** an older failed session with no retained diagnostics, or an unclassified failure
- **WHEN** its details are opened
- **THEN** the UI shows unavailable legacy details or an Unknown category with the available correlation context, without claiming the failure is retryable.

#### Scenario: Sensitive or cross-session diagnostics

- **GIVEN** an exception containing a secret or a details request outside the caller's scope
- **WHEN** diagnostics are retained or read
- **THEN** credentials, capabilities, connection strings, private paths, raw prompts and evidence payloads are excluded before persistence; debug text and stacks are sanitized and bounded, raw exceptions are never exposed, and unauthorized reads reveal no diagnostic record.
