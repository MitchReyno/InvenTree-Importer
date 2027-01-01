## MODIFIED Requirements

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
