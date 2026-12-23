# Design assessment

## Context and grounding

### Where the CLI starts

Session turns start the provider CLI in only two places:

- `runClaudeSession` (`session/session-adapters.ts:189`);
- the Codex adapter (`:420`).

Both go through `AgentChild` (`agents/child/child.ts`) with line framing. Probes and logins (`claude.ts`, `codex.ts`, the model-catalog readers, `codex-login.ts`) also use `AgentChild`, and this change leaves them alone.

In `AgentChild.receive`, stdout is handled in this order:

1. The whole chunk is counted against the output limit before it is split.
2. The chunk is split into lines, and each line is checked against the frame and queue limits, parsed with `strictJson` and queued.
3. An unterminated line over the frame limit is refused after the loop.

After any failure, all output is discarded. Stderr is only counted.

### Credentials

`agents/environment.ts` sets up each route's credentials:

| Route                    | Credential                                                                      |
| ------------------------ | ------------------------------------------------------------------------------- |
| Claude, VM subscription  | `CLAUDE_CODE_OAUTH_TOKEN` in the environment                                    |
| Codex, VM subscription   | `CODEX_HOME=/run/codex-state/account`, an account directory holding `auth.json` |
| Either provider, API key | `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` in the environment                      |
| Host subscription        | the host CLI's own store                                                        |

Host session turns allow no built-in tools: the adapter refuses any tool use that isn't an app tool (`session-adapters.ts:287`). VM tool turns allow Bash, so a tool can print anything the CLI can read.

### How a turn's result travels back

The adapter's return value is dropped at every step on the way back:

- `nativeTurn` (`shared-vm/native-turn.ts`) calls the driver, flushes the proxy, sends progress and returns nothing.
- `isolatedToolTurnAt` (`tool-client.ts`) returns nothing on `{ outcome: 'done' }`, and rebuilds errors with `workerOutcomeError`.
- `nativeTurnOutcome` (`native-outcome.ts`) turns errors into journal outcomes, passing on only the provider error and the cause.
- The guest runs `nativeTurn` directly for the direct route and `isolatedToolTurnAt` for tool sessions (`guest-turn.ts`). It sends `finalFrame`.
- The coordinator checks the final frame (`coordinator.ts` \~:895).
- A cancelled or disconnected VM turn has no final frame. The coordinator asks only for proof that the worker is gone. A lost connection is settled from the guest's journal.

### How the runner settles a turn

`session/session-runner.ts` settles a turn in one transaction keyed by `settledTurn = turnCount + 1`. Before that it replaces the error with `agent_timeout`, `agent_worker_interrupted` or `agent_cancelled` where those apply. The paths are:

- **Requeue without starting** (no free capacity): no turn ran.
- **Requeue after a startup timeout:** the CLI may have run.
- **Reap pending:** the slot is kept and the error is rethrown.
- **Retired profile:** fails without starting.
- **Normal settlement:** `finished`, `failed`, `interrupted`, `waiting_for_login`, `resume_unavailable`, or `cancelled` when the attempt is no longer live.
- **`interruptSessionState`:** a turn interrupted by a worker restart.

`retainSessionFailure` (`failures.ts`) wraps its insert in a savepoint, so a refused diagnostic can't roll back settlement.

### Infrastructure

- **Startup gate:** startup refuses a database whose migration set differs from the build's own (`operations/compatibility.service.ts`, `tooling/deployment/README.md`).
- **Archives:** they use `pg_dump` of the whole database (`operations/pg-tools.ts`).
- **Sweeps:** `processing/match/sweep.ts` is the existing interval-sweep pattern. The API process runs it.

### Frontend

- `AgentSessionCell` and `SessionRowItem` mount `SessionFailureDetails` only when Failure details is expanded.
- `SessionPageHeader` has a debug block.
- The session DTO has no turn count.

### Complexity

High in transport and settlement, low elsewhere. There is no new process, protocol version or dependency.

## Goals and constraints

The goal is to meet the requirements this change adds to `processing-agent-sessions` and its amendments to `provider-runtime`, `debug-mode`, `ui-design-system`, `agents-overview`, `operations-backup-restore` and the failure-disclosure requirement. The constraints:

- Capture never changes a turn's outcome, limits, timing or settlement.
- No provider credential leaves the process that ran the CLI. Where that can't be guaranteed, the record is withheld.
- The work is bounded: at most 256 KiB of stdout and 64 KiB of stderr text, with limited inspection work per line.
- Raw output never reaches logs, failure diagnostics, error responses or application archives.
- Old and new guests and coordinators work together. The database migration follows the documented drain–stop–migrate–start procedure.

## Decisions and alternatives

### Recorder taps in `AgentChild`, including the refusal points

`AgentChild` takes an optional `RawOutputRecorder`, which only the two session adapters pass. Capture work has its own budget, separate from the retained-text and provider-output limits. While the turn runs, only frames that still fit in the head are walked, at most 8 MiB of decoded text in all. Later frames go into a ring of their raw line bytes only, at most 8 MiB and 4,096 lines, oldest dropped first; parsed values are not kept, so the ring's heap cost is its bytes. Each ring entry is an owned copy in an unpooled allocation of exactly its length (`Buffer.allocUnsafeSlow` then `copy`), never a view of `AgentChild`'s read buffer and never a slice of Node's shared pool. When the CLI closes, each line is first scanned once without building anything, counting its values; a line over 100,000 values or depth 64 is a size marker without being parsed. The rest are parsed one at a time, with `AgentChild`'s parser limits, and walked newest first, until 224 KiB of redacted text is kept or 8 MiB has been walked. So a turn's last frames, including a small terminal error, are normally inspected, at most 16 MiB is walked per turn, and the walk is never repeated.

Finalization runs after the outcome is latched, never before it. When the CLI closes, the adapter finishes its normal reap and proxy cleanup and returns or throws its result as today. The recorder only puts its recorder into the sink, and nothing runs there until the record is taken. The host runner classifies the result and commits its settlement first; only then does it take the record, which starts the close-time walk and the final credential read and waits for them at most 500 ms, never past the capture cutoff. So no capture work runs on the worker's event loop before settlement, and capture can't move when settlement runs. On the VM, the tool worker and the guest send their terminal frame as soon as the result is latched, and the finished record goes in the trailing frame. Worker shutdown or an abort after the latch discards the pending capture and leaves the latched outcome alone. So a shutdown during finalization can't turn a known failure into `interrupted`, and can't close an active VM dispatch before its terminal frame exists.

Finalization is bounded so capture can never cost a turn its outcome.

- **Work is budgeted in bytes, charged before each step starts.** Every scan, parse attempt, embedded-JSON attempt, redaction pass and serialization is charged its input size against 16 MiB per turn. A step that would pass the budget, or whose input is over 1 MiB, is not started, and its line or string becomes a size marker. A tool-result string over 256 KiB, which could never be kept whole anyway, is a size marker without being scanned, and one string gets at most 1,000 embedded-JSON attempts. So no single uninterruptible step handles more than 1 MiB, and the total is fixed.

- **Two clocks, with different results.** The 500 ms work backstop, checked between steps, ends finalization early: the remaining lines become size markers and the record is marked `incomplete`. The turn's capture cutoff wins over everything: if it has passed when the CLI closes, or passes during finalization, the turn sends its outcome unchanged with no record. Finalization runs on the worker's event loop and yields after every 4 ms of work, so the capture wait's timer, a discard and shutdown are seen within one slice plus one line's walk of their time; the sink drops a record that arrives later than its wait.

- **The capture cutoff is carried to where the CLI runs, outside the durable command.** The runner computes it as the turn's deadline minus 2 seconds; on host turns the adapter reads it directly. On VM turns it never enters the journaled command, so the command the journal and reap proof hash is unchanged.
  - **Negotiated.** Coordinator to guest: a new guest advertises `capabilities.raw_output: 1` in its existing greeting, using the `capabilities` map that BI-034 (`bi-034-catch-version-skew-early`) defines in `shared-vm/greeting.ts`; only then does the coordinator wrap the command in an envelope `{ command, capture_ms }`. Otherwise it sends the exact legacy packet, and the turn has no cutoff and so no record. A missing name or map means the legacy packet, never a refusal. If BI-029 PR-C lands before BI-034, it sends a flat top-level `raw_output: 1` instead; BI-034's `parseTurnGreeting()` keeps reading that as an alias of `capabilities.raw_output`. Guest to tool worker: the socket keeps today's sequence (the supervisor sends the opening, the worker answers) unless the launcher opts both endpoints in. The launcher can't infer support from the image reference, because the `controlled-lifecycle` image replaces only the worker. So support is an explicit image label, `io.bench-intake.raw-output-handshake=1`, set in the `runner` stage of `runner.Dockerfile` and reset to `0` in `controlled-lifecycle`. `tool-turn.sh` reads the label and the immutable image ID in one `docker image inspect`, treats a missing or unreadable label as off, launches both the worker and the supervisor by that ID rather than the tag, and sets `INTAKE_VM_RAW_OUTPUT_HANDSHAKE=1` for both only when the label is `1`. A tag moved between inspection and launch therefore can't pair the handshake with a different image. Then, and only then, the worker sends a ready message first and the opening carries `capture_ms`. A mismatched pair never waits on a message the other side won't send.
  - **Anchored to the receiver's clock.** Each receiver notes its own time when it sends its greeting, or, for an opted-in tool worker, its ready message, for this turn. The sender stamps `capture_ms` when it sends, after `recordChild` on the coordinator. The receiver's budget is `capture_ms` minus the time since its own greeting or ready, so transit in both directions and any wait before dispatch count against it. That can only shorten the budget, never lengthen it.
  - **No cutoff, no record.** A turn recovered from the journal, or from an older coordinator, has no cutoff and so no record.

- **Checked bytes are sent as they are.** The tool worker and the guest serialize the terminal frame once, check that serialization, and send those bytes, so nothing is serialized twice. The recorder counts as started only once the provider CLI itself is known to be running. That is its first stdout byte, or, when `AgentChild` runs the CLI directly, the child's `spawn` event. A wrapper's `spawn` doesn't count: the Codex VM subscription route launches through `flock -n`, which can spawn and then fail on a held lock or a missing executable. A turn that never started the provider returns no snapshot, so it settles with its existing diagnostic and no row. The cost is accepted on the `flock` route: a Codex CLI that starts there and exits having written only stderr is indistinguishable from a wrapper failure, so it also gets no row. That route is withheld anyway, so the only thing lost is a record of totals. Every chunk read from stdout or stderr counts toward `bytes_read`. After that, the recorder is called at these points:

- **Each accepted line**, with its raw text and the frame `AgentChild` already parsed. A head line is walked from that frame; a tail line keeps only its bytes and is parsed again at close.

- **The output-limit refusal**, raised before the chunk is split. The whole chunk counts as refused, with the marker `[N bytes refused: output limit]`.

- **The frame-limit and queued-byte refusals inside the line loop.** The refused line and the rest of that chunk count as refused, with the marker `[N bytes refused: frame limit]` or `[… queue limit]`.

- **The frame-limit refusal after the loop**, for an unterminated line. Same marker.

- **A line that isn't valid JSON** (`agent_protocol_invalid`). It is kept only as a marker with its size.

- **An unterminated line at close.** It gets the marker `[unterminated line: N bytes]`. `AgentChild` reports the turn however it does today.

- **Output read after a failure or a drained memory exit.** It is counted as read and refused, not kept.

- **Each stderr chunk, and the stderr-limit refusal**, which counts the chunk that passed 128 KiB as refused.

- **The buffered partial stdout line**, counted as refused with a marker before `reject()` clears the buffer, whatever the refusal or cancellation.

Every call is guarded. An exception marks the record `incomplete` and detaches the recorder.

Bounds:

- **Head:** whole lines up to 32 KiB.
- **Tail:** a queue of whole lines, with the oldest dropped once it passes 224 KiB.
- **Long lines:** a line longer than its part's budget is cut, with a marker.
- **Gap marker:** between head and tail.
- **Stderr:** a 64 KiB tail, cut on UTF-8 character boundaries. `AgentChild` accepts at most 128 KiB of stderr per turn, so the recorder buffers the whole accepted stream and redacts it in one pass at close, known values and patterns alike, before taking the tail. A match split across chunks is therefore whole when it is redacted, and the tail is cut from text that is already redacted. Whenever stderr ends early rather than at a clean CLI exit (the stderr-limit refusal, a stdout refusal or other failure that discards later output, cancellation, or a reap), the unresolved suffix is masked before the tail is taken: the final run of text that could still be the start of a known value or a pattern match is replaced by a `[cut: N bytes]` marker.

Markers count against the budgets. The totals are `bytes_read`, `bytes_kept`, `bytes_omitted` and `bytes_refused` for each stream, plus `lines_read` and `lines_omitted` for stdout. Every marker is a line of its own in the form `[raw-output: …]`.

Limits depend on the profile:

- a host turn uses `DEFAULT_LIMITS`: 256 KiB per frame and 2 MiB per turn;
- a Claude VM tool turn uses `TOOL_SESSION_LIMITS`: 4 MiB per frame, 512 MiB per turn and 8 MiB queued.

The fixtures name the profile they use.

Rejected: recording in the adapters after parsing. That would miss refused output and stderr, and would mean the same code in two places.

### Redaction that keeps text only when it can classify it

1. **Stdout frames.** Each accepted stdout frame is the value `AgentChild` already parsed. The walk stops at depth 64 or after 100,000 nodes. Each string, property names included, is decoded and redacted by every rule, the patterns and home prefix included, before the value is serialized again. If that would make two property names in one object equal, the frame is kept only as a size marker:

   - known secret values;
   - base64 strings of 2 KiB or more, replaced with `[base64: N bytes]`;
   - the provider's own reasoning for this turn: Claude `thinking` and `redacted_thinking` blocks, and Codex `reasoning` items with `item/reasoning/*` and `reasoning*Delta` notifications (their summary, content and delta text).

   Text is kept only for frames with a recognized layout. For Claude these are the stream-json `type` values `system`, `assistant`, `user`, `result` and `stream_event` with known content block types, plus the `control_response` replies to `initialize` and `mcp_status` that `claude-session-admission.ts` reads, with their reviewed fields. For Codex they are the JSON-RPC responses and notification methods in the fixtures. Any other layout, or an unknown content block type, is kept as a fixed marker giving only its size. Its `type` or `method` is untrusted text and isn't copied. A frame that hits a walk limit is kept only as a size marker, as is any stdout line that wasn't accepted as a frame. Text is kept only when the walk finished. Every reasoning shape the walk recognizes comes from the recorded fixtures of both CLIs.

2. **Stderr.** Stderr text goes through:

   - known secret values in plain and JSON-escaped form;
   - base64 runs of 2 KiB or more;
   - `sk-ant-…`, `sk-…` and JSON Web Token patterns, matched in the text as it is, with no word start required;
   - each `Bearer` word, in any case, with the next 64 characters, whatever they are. Past them the span runs on through whitespace and colour codes to the end of the next token, so padding can't push a token out of reach. The reach and the padding are read in the text as written, with its JSON quoting undone one layer at a time as a parser reads it, `\uXXXX` included, so padding quoted any number of times, in any mix of escapes, reads as the formatting it stands for. A control sequence's final byte can be `\`, which that reading may pair with what follows, so a sequence cut short still counts as formatting, and since no reading can tell every such pairing from the token after it, a span that ends anywhere but at whitespace runs on to that reading's next whitespace. Undoing quoting changes only characters at a backslash, and a token holds none, so the rest of a token never reads as whitespace. Each span's end is mapped to the first kept character at or after it. The 64 characters are counted in that reading, which can only cover more of the kept text. A text quoted more than 32 layers deep loses everything after the word. Nothing within the reach is parsed, so no formatting there can hide a token. A token more than 64 characters away behind other text is an accepted risk, #445. The word goes with them, so the record's last check refuses any `bearer` left. Ordinary prose such as "the bearer of" loses up to 64 characters too;
   - the host home directory prefix, replaced with `~`.

   Neither CLI writes its reasoning to stderr; the fixtures pin that.

   Every check reads one form of the text, the form the record keeps: `\uXXXX` and `\/` escapes undone until none remain, at most four layers deep. Classification of reasoning (an object's `type` and `method` and its property names), redaction, the residue check and the record's last check all use that one decoder, so nothing is classified under one spelling and kept under another. Text still escaped after four layers keeps only its size, and a property name or discriminator that deep refuses its frame.

   One reading departs from that form, and only to redact more: the padding after a `Bearer` word. The decoder undoes `\uXXXX` without regard to the backslashes around it, so in the kept form a quoted escape can't be told from text (a quoted `n` keeps as `\n`). The word and the span replaced are in the kept form; only where the span ends is worked out from the text as written, and mapped forward to a kept character. Stderr's early-end cut therefore gives redaction the raw text before the cut, which decodes to the kept text before it.

3. **Patterns and home prefix.** The patterns and the home prefix rule run on each decoded stdout string during the walk, and once more over the serialized frame as a check that only replaces values, never property names.

**Tool output.** Tool output is kept as tool output, after secret and base64 redaction, with one more rule. A Claude VM agent has shell tools and its own transcript on disk, so a tool result can carry real provider reasoning, and the recorder can't tell where a tool's text came from. So inside tool-result text, every line or embedded JSON value that parses as a provider frame or item carrying a reasoning block has that block replaced by the same placeholder. The blocks are Claude `thinking` and `redacted_thinking` and their deltas, and every reasoning shape the pinned Codex CLI (0.166.0) prints or writes to its rollout files: the `reasoning` item with its `summary_text` and `reasoning_text` parts, the `agent_reasoning` and `agent_reasoning_raw_content` events and their `reasoning_content_delta` and `reasoning_raw_content_delta` deltas, and the `Reasoning` turn item with `summary_text` and `raw_content`. One registry of these types and their text fields serves both walkers and the residue check, so a shape added for one is checked by all three. JSON cut short can also hide its type: with keys reordered, as `jq -S` sorts them, a reasoning field comes before `type`, and a cut there leaves no type to match. A part that parses on its own, such as a notification's `params`, also loses the parent that classified it. So a string that leaves a JSON bracket open and uses a registered reasoning field name as a key keeps only its size, whatever order or nesting its keys have. It is read whole, before any part is parsed. Brackets are counted in the text as written and as decoded, where an escaped quote still reads as escaped, so a brace inside a string can't close an object early. The cost, Mitch's decisions on 2026-12-11: a cut JSON string with a `text`, `content`, `delta` or `data` key keeps only its size, even when its type came first and wasn't reasoning, and so does JSON quoted inside a string when it holds such a key, as its brackets read as open there. A bracket that closes out of order counts as open, and the string is judged whole, so a complete object with such a key beside a stray bracket elsewhere in the same output keeps only its size too (#666). Two known gaps remain: cut reasoning that a preview closes into balanced, invalid JSON without its type is kept (#664), and so is reasoning JSON printed with terminal colour codes (#665). A file that merely holds reasoning-shaped JSON loses those blocks too; that is the accepted cost. All other tool output is kept, including plain text. A tool that prints excerpts of the transcript without their JSON wrapper can't be told apart from any other text, so that reasoning stays in the record. This is a known limit, consistent with the best-effort decision for the Claude VM route: the guarantee covers structured reasoning only, and the record stays within the session's own read scope. The same scan runs on every string the record keeps, not only tool-result fields, so a block a tool printed and the model then quoted in its text or result is replaced in both; a string over 256 KiB keeps only its size wherever it sits. The residue check reads text both with backslashes dropped and with JSON whitespace escapes read as whitespace, since a backslash can be an escape or text.

The code lives in `agents/raw-output/raw-output.ts`, with file and environment access injected so tests use synthetic credentials.

Rejected: a text-only fallback for large frames, which can't recognize reasoning reliably.

### Credentials: known, or withheld

Text is kept only on a route whose credentials the recorder can know:

| Route                                    | Credential source                                                                                  | Capture                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude VM subscription                   | `CLAUDE_CODE_OAUTH_TOKEN` in the environment, and `claude-store` read at start and at finalization | text, best effort (see the decision below); the final read runs in an unref'd worker thread and is abandoned after 200 ms or the remaining capture budget, whichever is shorter. On abandon, the result listener is detached and a late result ignored, but an `error` handler that discards late errors stays attached until the worker exits. `terminate()` is requested without being awaited, and then `unref()` is called again, because `terminate()` re-refs the worker in the pinned Node version. So a stuck read can't keep the process alive, crash it, or delay the outcome; if it throws or is abandoned, the record is finalized with the tokens already known and the patterns, and marked incomplete |
| Host API key (either provider)           | `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` in the environment                                         | text                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Codex VM subscription                    | `$CODEX_HOME/auth.json`, which the CLI may refresh during the turn                                 | withheld                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Host subscription (either provider)      | the host CLI's own store, not read by the app                                                      | withheld                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Any route the recorder doesn't recognize | —                                                                                                  | withheld                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

On every text route, the known values also include the capability the CLI itself sees (on VM turns, the guest-local MCP capability from `mcp-proxy.ts`, not the host's durable one) and environment values of 8 characters or more whose names contain `TOKEN`, `KEY`, `SECRET`, `PASSWORD` or `CREDENTIAL`. A host API-key Codex turn may also write the same key to its `auth.json`; that is the same value, already known.

A withheld record keeps its totals and `withheld: 'credentials_unestablished'`. No text is collected for it at all, so none can leak.

Rejected:

- watching the Codex account file. Change events can merge, so a short-lived token could be missed, and Codex refresh tokens are opaque, so no pattern catches them;
- blocking token refresh during a turn. A long turn could then fail to log in, which is a behaviour change outside this change.

### One record shape, handed off at every boundary

`contracts` defines `RawOutputCapture`:

- `stdout`: `text`, `bytes_read`, `bytes_kept`, `bytes_omitted`, `bytes_refused`, `lines_read`, `lines_omitted`;
- `stderr`: `text`, `bytes_read`, `bytes_kept`, `bytes_omitted`, `bytes_refused`;
- `redactions`, `incomplete`, and optional `withheld`.

The schema sets UTF-8 byte limits on both texts and allows no extra properties. Every boundary below passes on the snapshot it was given, separately from how the error is classified:

Each process keeps its own `RawOutputSink` per turn, created by the outermost caller in that process and passed down. Writers put a snapshot in the sink; nothing puts one on an error, and no error is retyped. Across a process boundary the snapshot travels in a trailing `{ raw_output }` frame sent after the unchanged terminal frame. The receiver passes on or throws the terminal result first, then checks the trailer and writes it into its own sink.

| Process                  | Sink owner                         | Writer                                                                                                                                                                                                                                                                                                                                     | How it leaves the process                                                                                                                                                                                                                                   |
| ------------------------ | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Host session             | the runner, per turn               | the adapter's recorder, finalized when the runner takes it after settling the turn                                                                                                                                                                                                                                                         | taken by the runner after settlement commits and handed to the writer                                                                                                                                                                                       |
| Tool worker              | the worker's turn handler          | the adapter's recorder                                                                                                                                                                                                                                                                                                                     | the handler sends its terminal message exactly as today (`{ outcome: 'done' }` or `workerFailure(error)`) as soon as the result is latched, whatever was thrown, then awaits the sink's pending capture and sends it as the trailing `{ raw_output }` frame |
| Guest, direct route      | `nativeTurn`'s caller in the guest | the adapter's recorder; `nativeTurn` takes the pending capture from it in `finally`, after `proxy.close()`, whichever error wins                                                                                                                                                                                                           | the terminal frame as today, then the finished capture as the trailing `{ raw_output }` frame                                                                                                                                                               |
| Guest, tool-worker route | the guest's turn handler           | `isolatedToolTurnAt` returns the worker's terminal result at once, mapped by `workerOutcomeError` as today, with a promise of the worker's checked record                                                                                                                                                                                  | the terminal frame as today, then the trailing `{ raw_output }` frame                                                                                                                                                                                       |
| Host, VM route           | the runner, per turn               | the coordinator returns or throws the terminal result at once, with a promise of the guest's checked record; the runner classifies the result and settles the turn, and the record then goes into its sink when the promise resolves (at most 500 ms); `nativeTurnOutcome`'s `onRawOutput` step forwards it, `resume_unavailable` included | as for a host session                                                                                                                                                                                                                                       |

So an adapter that rethrows an ordinary error unchanged, or a VM `proxy.close()` that rejects in `finally`, keeps its error and its outcome, and the snapshot still reaches settlement.

Each receiver (the guest for the tool worker's record, the coordinator for the guest's) also checks the record against its own sealed route for the turn. A record carrying text on a withheld route, or any record on a journal-recovered turn, is dropped with `raw_output_dropped` and a reason code, and the outcome is unchanged.

The terminal outcome never waits on its capture. On a negotiated turn, the guest journals and sends the terminal frame exactly as today, with no `raw_output` field. Then, as a separate trailing frame on the same connection, it sends `{ raw_output }`. The outcome comes from the terminal frame alone. Each receiver (the guest after the tool worker's terminal message, the coordinator after the guest's) waits for the trailing frame for at most 500 ms after the terminal frame, and never past the turn's capture cutoff or while the turn is being aborted. It then goes on without a record if the frame is late, partial or invalid. So a stalled relay can lose the record, but never delays settlement or changes the outcome.

The terminal result is latched before any trailer wait. The guest journals and forwards the tool worker's terminal result at once, as today, then relays the worker's trailer as its own if it arrives in time. The coordinator returns the terminal result together with a promise of the trailer. The runner classifies the result and commits settlement first, and only then does the coordinator read the trailer, for at most 500 ms. A worker shutdown or abort during a trailer wait therefore can't turn a known `failed` or `finished` result into `interrupted`. Settlement keeps its existing durable cancellation and ownership checks.

The trailer has an explicit owner. Before `isolatedToolTurnAt` or the coordinator returns or throws the terminal result, it hands the socket and its listeners to a bounded trailer reader. The caller's `finally` then no longer destroys that socket or closes that client; the reader does, when the trailer arrives, fails or times out. The caller gets the trailer handle through its sink, separately from any error. The runner's routine `turnControl.abort()` after classification doesn't cancel the reader; it finishes its at most 500 ms wait before routine teardown. Only worker shutdown cancels it, and that drops the capture alone, since the result is already latched. No caller awaits the trailer before returning, so the latch holds.

Once a valid terminal frame has been read, any failure reading the trailer (an oversized length prefix, malformed JSON, a truncated payload, a closed or reset stream) drops only the capture and closes the stream. It never enters frame-read recovery, `ResearchReapPendingError`, or the coordinator's active-dispatch recovery. The tool worker and guest use the same pattern under the opt-in handshake. A turn that didn't negotiate sends no trailing frame.

Before sending the trailing frame, the tool worker and the guest check the record against the schema and serialize it once. If the check fails, or the frame would pass the 4 MiB limit, they send no trailing frame, so a bad capture can never turn into a frame-read failure or a pending reap. A receiver that finds an invalid record inside a valid frame drops it. Either way a fixed `raw_output_dropped` event is logged with a reason code. A terminal frame that is itself corrupt or oversized is handled exactly as today. Journal recovery, disconnected cancellation and reap-pending turns have no record.

Rejected: a separate bounded delivery for cancelled VM turns. It would need its own channel and acknowledgement, which is outside this change.

### A table of its own, written just after settlement

A new migration, `NNNN_agent_session_raw_output.sql` with the next free number chosen when PR-B is written (`0067` at the time of planning; `src/operations/migration-files.policy.test.ts` refuses a shared number), adds `agent_session_raw_output`:

- key: `attempt_id` and `turn_count`. No foreign key to `agent_session`: its key-share lock on the session row, held until the store commits, would make the next turn's settlement (`FOR UPDATE` on that row) wait on a store. The insert checks the session exists instead, sessions are never deleted, and the sweep removes every row after 14 days;
- `provider`;
- `settled_state`, as text;
- `meta`, as text holding the small, validated metadata: totals, flags (`incomplete`, `withheld`) and line counts, at most 4 KiB;
- `capture`, as text holding the serialized stdout and stderr;
- `captured_at`, with an index.

The record is finalized only after settlement commits (see the boundary table), so it can't be written inside settlement's transaction. Once settlement has committed, the runner starts taking the record and, on a path that stores one, hands the pending record to the worker's raw output writer (`startRawOutputWriter`) and returns without waiting for either. The writer stores records one at a time with `retainRawOutput`, each in a short transaction of its own. Storage therefore can never delay, block or roll back settlement, and a turn's workflow never waits on it, so a store can't hold one of the session queue's eight workflow slots. The writer holds at most 8 records; past that a record is dropped with `raw_output_queue_full`, and shutdown drops what is queued. A worker that stops between the two commits leaves that turn without a record; that is accepted, like any capture lost at shutdown.

`retainRawOutput` checks the serialized size and shape in the app first, so predictable refusals never reach the database. It then inserts with `ON CONFLICT DO NOTHING`, guarded by the session existing and having reached the turn (`agent_session.turn_count >= turn`). It takes no lock on the session row at all, so neither a claim nor a later settlement ever waits on a store. A claim that moves the session on before or during the store leaves the record under the turn that ran, which is the turn it describes; the paths that could store for a turn that never ran (a stale settlement, a requeue without starting) don't store at all. A refusal or failure logs a fixed event and nothing else.

PostgreSQL quotes the whole failing row in the detail of a `CHECK` or `NOT NULL` violation, and parses `jsonb` with errors that quote the input, and the server can log either. So the table has no `CHECK` constraints and `capture` is `text`, not `jsonb`: size, state and non-null are checked in the app, and the only errors the insert can still raise are a duplicate key (whose detail names only the key), connection loss and resource errors. A text value the database's encoding can't represent fails the bind with the character's bytes in the error, so the check below also requires both the server and client encodings to be UTF-8. The insert is parameterized. Bound values must not be logged on success either: the grants step runs `ALTER ROLE <runner> SET log_parameter_max_length = 0` (a superuser setting, so it is set by the role setup, not the worker) and `log_parameter_max_length_on_error = 0`. These are set in a step of their own after the grants, so a provisioner without the right still grants the rest and logs `raw_output_parameter_logging_unset`. Before binding a capture, `retainRawOutput` checks that the session can't log a bound value for as long as it lasts, and skips the insert with a fixed event otherwise: both limits must be `0` and come from the role or database (`pg_settings.source`), which a configuration reload doesn't override in a running session, neither `auto_explain` nor pgAudit may be loaded in the session at all, whatever its settings, since a reload can't load a module into a running session; and the server and client encodings must both be `UTF8`. It also forces generic plans for the transaction, so no plan is built with the values in it. The worker runs the same check once at startup, on a bounded connection that gives up after 2 seconds or at shutdown, and if it fails or times out, logs `raw_output_logging_unsafe` and stores nothing; a server that loads either module, or sets the limits only in its configuration file, therefore never stores a record. A superuser can still change the role's settings or the server's logging hooks; that is outside this design. The app logs only the SQLSTATE, never the error message or detail. Reads parse `meta` and `capture` in the app.

The runner learns from settlement which path it took. When each path stores a record:

| Path                                                                                                                                                                           | Record                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------- |
| Normal settlement: `finished`, `waiting_input`, `queued` for pending input or an owed turn, `failed`, `interrupted`, `waiting_for_login`, `resume_unavailable` and `cancelled` | stored with the settled state |
| Requeue after a startup timeout, with a snapshot                                                                                                                               | stored as `queued`            |
| Requeue without starting                                                                                                                                                       | none                          |
| Retired profile                                                                                                                                                                | none                          |
| Reap pending                                                                                                                                                                   | none                          |
| `interruptSessionState`                                                                                                                                                        | none                          |
| A stale settlement: the turn count moved on, or the turn's slot was already released                                                                                           | none                          |

The settlement runs inside `retryFenceRefusal`, and a refused settlement is replayed; the record is stored once, after the replay commits. No other database error is retried, because retrying after an uncertain commit could settle the turn twice. If settlement throws, the capture is discarded.

The storage transaction has an aggregate 2-second deadline, from checkout to commit. The app holds it: every statement goes through one guard that, just before sending, refuses once the deadline has passed or the worker's shutdown has begun, whether or not a timer has run yet; past the deadline the running statement is cancelled, the record dropped and the connection kept only if it then rolls back, so an unanswered statement or an uncertain commit never holds the turn, and a commit is never retried. The sweep's batches go through the same guard. Before each statement (the parameter-logging check, the insert, the commit), `SET LOCAL statement_timeout` and `lock_timeout` are also set to the time remaining, the lock limit capped at 1 second. A blocked capture table therefore holds a store for at most about two seconds, plus the time its connection takes to recover, and never a turn or its settlement. A lost connection loses the record and ends raw output for the process.

One rule covers every piece of raw output work after settlement: it runs off the turn's path and drops the record rather than wait. PR-E's section "Turning retention on safely (PR-E)" replaces the connection arrangement described here (a one-connection pool) with one client opened last at startup, and states the bounds and accepted limits that now apply.

The insert is `INSERT … SELECT … WHERE (SELECT count(*) FROM agent_session_raw_output) < 5000`, with the turn guard above. The sweep releases that budget as it deletes rows. At the cap the row is skipped and a fixed `raw_output_storage_full` event is logged. A row is at most about 770 KiB, so the live data stays under about 3.8 GiB, and concurrent stores can overshoot by one row each. This is a budget on live rows, not a disk ceiling: Postgres reuses the space deleted rows free, and no extra physical reclamation is planned.

Grants:

- the runner role gets INSERT, `SELECT (attempt_id, turn_count, captured_at)` and DELETE: enough to insert, find expired keys and delete them, without reading text; the same step sets its two parameter-logging limits to `0`;
- the API role gets SELECT.

State of a stored record:

| Field                       | Meaning                                                  | Set by                                                                             | Cleared by                             | Read by                                                                       | Invariant                                                                              |
| --------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `attempt_id`, `turn_count`  | the turn the record belongs to                           | `retainRawOutput` through the writer, once, after that turn's settlement committed | the sweep, 14 days after `captured_at` | the sweep (keys only); the API reads (PR-D), within the session's read scope  | at most one row per attempt and turn; written only for a turn the session has reached  |
| `provider`, `settled_state` | the CLI, and the state settlement committed              | as above                                                                           | as above                               | the API reads                                                                 | `settled_state` is a state the turn actually settled to on a path that stores a record |
| `meta`, `capture`           | the totals and flags, and the redacted stdout and stderr | as above, from the record finalized after settlement                               | as above                               | the API reads only; the runner role can't select them                         | passed the recorder's last check and the app's size and shape checks; never logged     |
| `captured_at`               | when the record was stored                               | as above                                                                           | as above                               | the sweep; the API reads, which treat a row older than 14 days as unavailable | indexed; no reader returns a row older than 14 days                                    |

Rejected: keeping the record in the `agent_session_failure` diagnostic, which is 16 KiB, built from fixed lists, and kept for failures only. Rejected (2026-12-09): writing the record in a savepoint inside settlement, as first planned. It would need the record finalized before settlement, which lets capture work delay settlement; PR-A's review rounds 9 and 10 removed exactly that.

### Retention by the agent worker, with expiry checked on read

`startRawOutputSweep` runs hourly in the agent worker process, which already connects as the runner role, on the raw output connection above. Runs never overlap. Each run deletes up to 20 batches of 500 rows with `captured_at` more than 336 elapsed hours (14 days) ago, counted in hours so a clock change can't stretch it, through the index, stops early at shutdown, and leaves any backlog to the next run. A failed run logs a fixed event.

Reads apply the same cutoff, so a late sweep can't extend access.

`nativePgTools.dump` adds `--exclude-table-data=public.agent_session_raw_output`, so archives keep the table and none of its rows.

Rejected: running the sweep in the API process. The API role would need DELETE, which goes against least privilege.

### Reads: known turns and one unavailable state

- `GET /api/v1/agent-sessions/:attemptId/raw-output` returns `RawOutputTurnList`. It takes the newest 50 turn numbers of `1..turn_count` from `agent_session` first, then joins only those to their rows, selecting `meta` and never `capture`, plus `failure_turn` when the attempt's retained diagnostic is for its current turn (`turn_count`); an older turn's diagnostic is not used.
- `GET /api/v1/agent-sessions/:attemptId/raw-output/:turn` returns `RawOutputTurn`. For a known turn with no readable row it returns `{ available: false }`. A turn outside `1..turn_count` returns 404.

Both join `processing_attempt` and `command` for actor and target binding, as `readSessionFailure` does. Arguments are checked against their patterns before any query.

Rejected: telling "expired" apart from "not captured". There is no per-turn history that survives the sweep, so a single honest state is shown.

### Trigger apart from the diagnostic

`RawOutputButton` and `RawOutputDialog` (`components/agents/`) use the shared `Dialog`. The button is rendered:

- on failed attempts, beside the Failure details toggle in `AgentSessionCell` and `SessionRowItem`, in `SessionPanel`, in `SessionPageHeader`, and in `AttemptDivider` for each failed earlier attempt, bound to that attempt's ID. It is outside `SessionFailureDetails`, so it shows when the details are collapsed or their read failed;
- in debug mode, in `SessionPageHeader`'s debug block for every session, with no gate on turn count.

The dialog:

- fetches the turn list when it opens, and a turn's text when that turn is selected;
- opened from a failure, selects the failure's own turn, which the list returns as `failure_turn` from the retained diagnostic's `turn`, even when that turn has no record; otherwise the attempt's newest turn;
- shows "No turns yet" for a session with none;
- uses query options with no persistence and no cache once it closes;
- closes when debug mode turns off while it was opened from the debug entry;
- lists the newest 50 turns and says when older ones are not shown;
- has Copy, and Download as `turn-<n>-stdout.txt` or `turn-<n>-stderr.txt`. The stdout text mixes JSON lines with markers, so it is not offered as JSON Lines;
- has a note line covering omitted, redacted and withheld output.

### Turning retention on safely (PR-E)

Retention is switched on only after #533 and the four limits below are closed, and after #532 and #534, the redaction gaps, are fixed in their own PRs. Decisions are Mitch's, 2026-12-11.

The bar is bounded, not absolute. Capture shares the worker's process, event loop and PostgreSQL server with the turns, so "never affects a turn" can't be shown. Plan review rounds 1 and 2 kept finding narrow windows, and Mitch chose stated, tested bounds instead. Each rule below gives its bound, and "Accepted limits" names what remains.

- **Capture work comes after settlement, in small units (#533).**
  - The live tap only copies and counts bytes. The head keeps raw lines within its byte budget, chosen by raw size, as the ring's are; a line that doesn't fit, the first included, goes to the ring, whose byte budget counts it, so the tail keeps it whole when it fits there and cuts it when it doesn't. A line over the per-line limit is counted, not copied. Once the capture cutoff passes, the tap keeps nothing more.
  - All parsing and redaction runs in `finalize`, which starts only after settlement. Its units go through one worker-wide capture queue (`nextCaptureUnit`), which runs one unit per event-loop turn (`setImmediate`), so several recorders finalizing at once still take turns with every other callback.
  - A stdout unit processes whole lines for up to 1 ms (`UNIT_MS`) before it yields, so it is at most 1 ms plus one line of at most `STEP_MAX_BYTES`. The tail's bookkeeping checks the same slicer every 256 entries.
  - Stderr's redaction is one unit over the accepted stderr, up to its 128 KiB input cap, because redaction must see across line breaks: the `Bearer` matcher spans them. Its final leak check runs in units of its own.
  - The coordinator's trailer, its bytes copied chunk by chunk, its parse and its check; the record's final join and check; the store's serialization and node-postgres's encode of the bound text: each is a unit of its own.
  - The live tap's work per completed stdout line is at most one copy of the line, up to the line cap, plus constant work per ring eviction.
  - `liveWalkBytes` and the head rescan go.
  - Bound: capture can delay another turn's event handling by at most one unit. Each unit kind's largest size is capped, and its time is measured on the dev machine and recorded in the PR. Tests check the caps and that units run one per event-loop turn, not wall time.
  - `AgentChild` still parses each operational frame before settlement, as it must.
- **The coordinator reads a trailer only after settlement.** The coordinator's trailer hand-off waits for the runner's settlement commit, within the cutoff, so no trailer is parsed or checked in the worker before the turn has settled. The guest and the tool worker send their terminal frame before taking their record. Their own trailer reads may run before the host commits; they run in the VM, one process per turn, and can't delay a host turn.
- **One raw output connection, opened last at startup, never replaced.**
  - Before `DBOS.launch()`, while nothing else uses them, the worker opens every pool it needs to its maximum and keeps them open: the turn pool, the writer pool, and DBOS's system database pools, which the worker owns. The budget is counted from those connections, with every pool checked to be still full before and after raw output's dial.
  - Raw output's connection opens then, also before launch. Turns are admitted to capture (`rawOutputWriter`) only after launch, so a turn DBOS recovers during launch keeps no record.
  - If raw output stays off, or loses its connection during the startup checks, the pools are returned to ordinary use before launch: idle clients closed, each close waited for, and the idle timeout restored. A loss later only restores the idle timeout, including for clients already idle, so no turn's client is taken.
  - The raw output connection opens only if the login role, the database and the server each still have room for it.
  - It is a single `pg.Client`, not a pool, behind a queue the writer and the sweep share, owned by raw output. Raw output never opens another connection.
  - Losing the client (an idle disconnect, a socket error, or no rollback within 10 s of a failed or cut statement) fails every queued task and ends raw output for the process, logged as `raw_output_disabled`.
- **Events written off the event loop.** Raw output events (storage reports, `raw_output_queue_full`, `raw_output_dropped`) go to a sink:
  - it holds at most 64 events and writes one at a time with asynchronous `fs.write` on fd 2, on libuv's thread pool;
  - when full, it drops events and later reports how many were dropped;
  - at shutdown, it drops whatever is still queued.

**Accepted limits**, recorded in the PR and not filed as defects:

- At full server capacity, a turn or writer connection that must reconnect may find no slot while raw output holds its one connection. Deployments size `max_connections` for the worker's budget; the startup check refuses raw output when they don't.
- When raw output stays off at startup, the worker returns the connections it opened for the budget before it goes on, waiting up to 10 s for each to end. Past that, it destroys the socket and goes on; PostgreSQL ends that session when it next reads, so for that moment a slot may still be counted.
- Capture can delay another turn's event handling by one unit at a time: a line, the stderr text, the trailer parse or the serialization, each size-capped.
- A blocked stderr can keep one libuv thread-pool thread busy with an event write. Turns' own file operations share that pool (four threads by default), so they run with one fewer until the write completes.
- The startup check counts the database's and server's sessions from `pg_stat_database.numbackends`, which includes parallel workers. PostgreSQL hides another role's `backend_type` from the runner role, so they can't be told apart without `pg_monitor`. A parallel query running at startup can make the check find no room when a login slot is free; raw output then stays off until the worker restarts, logged as `raw_output_connection_unavailable`. The error is only ever towards refusing.
- A turn that DBOS recovers during `DBOS.launch()` reaches its capture decision before turns are admitted, so it keeps no record even when raw output's connection is open. Turns after launch are recorded.
- At shutdown, one event write already in flight to a blocked stderr can outlive the sink's deadline.
- After a cut store's connection is given up, its backend keeps its connection slot until PostgreSQL ends it: the protocol cancel stops the statement when it is delivered, and the connection's own `statement_timeout` (the store's deadline) bounds it when not. Raw output opens nothing in its place, so the slot is held by a connection already counted in the budget.

Rejected:

- Runtime headroom checks before each open. A check can't reserve a slot, and node-postgres has no idle-only checkout.
- A separate login role for raw output. It needs new credentials and doesn't cover the server limit.
- A worker thread or child process for capture. It isolates the event loop fully, but adds IPC and new failure modes for a bench tool.

## State, authority and failure behavior

```text
CLI ─stdout/stderr─▶ AgentChild (lines + refusal markers) ─▶ RawOutputRecorder (bound, redact, credentials)
  host: adapter ─▶ runner
  VM:   adapter ─▶ nativeTurn ─▶ [tool worker ─▶ isolatedToolTurnAt] ─▶ nativeTurnOutcome ─▶ guest finalFrame ─▶ coordinator (check)
runner, after settlement commits ─▶ agent_session_raw_output ◀─ API reads (actor + target, 14-day cutoff)
                                                    ▲
                                    agent worker sweep (hourly, 14 days)
```

The record stays within its session's read scope, never enters logs or archives, and is deleted by age only. Debug mode changes only where the button shows. A capture, transport or storage failure always leaves the outcome as it would have been.

## Verification strategy

- **Recorder unit tests:**
  - bounds and markers at budget edges;
  - UTF-8 cuts;
  - every redaction rule, including JSON-escaped values and values split across stderr chunks;
  - walk limits and the size marker for frames that can't be classified;
  - recorded reasoning shapes from both CLIs, including whitespace and escaping variants;
  - the credential route table;
  - withheld records, with no text collected, on Codex VM subscription, host subscription and unknown routes;
  - `incomplete` after an exception.
- **`AgentChild` tests** with a scripted fake CLI, covering every refusal branch. The existing child tests are also run with a recorder attached and still pass.
- **Adapter and hand-off tests** for each row of the boundary table: success, failure, a proxy error after the CLI, `resume_unavailable`, the direct and tool-worker routes, and mixed-version frames in both directions.
- **PG-tier tests** for each row of the path table:
  - one row per settled state, and one row after a replay following a fence refusal;
  - a claim moving the session on before or during the store neither waits for it nor loses the record of the turn that ran;
  - a refused or blocked insert after settlement has committed, giving up within its deadline;
  - grants;
  - the sweep's cutoff, run as the real runner role;
  - the archive dump leaving out the rows.
- **Route tests:**
  - list and turn reads, including read-time expiry;
  - legacy attempts;
  - unknown turns and out-of-scope reads returning 404;
  - malformed arguments.
- **Frontend tests:**
  - the button on collapsed rows, on an earlier failed attempt's divider, and when the details read fails;
  - default selection with and without a failed record;
  - a session with no turns;
  - debug visibility, including turning debug mode off with the dialog open;
  - lazy fetches, Copy, Download, notes and the unavailable state.
- **Canary credential test:** a fake CLI with inert canary credentials runs as a Claude VM tool turn on the subscription route and as a host turn on each API-key route. The test checks the worker frame (VM only), the stored row, the read response and the download, and also checks that the other text is kept. A Codex VM subscription turn with an opaque canary in its account file, and a host subscription turn, are both checked for withheld records. The tool worker refuses API-key authentication, so the API-key routes are host only.
- **Manual evidence on the PRs:**
  - PR-C: real Claude and Codex VM turns on an isolated test build with `RAW_OUTPUT_RETENTION` overridden on, labelled as such, with the stored rows searched for the guest-local capability as a smoke test;
  - PR-E: the same check on the shipped build once retention is on, with the rows shown in the dialog (PR-D's demo uses a local build with the override);
  - a demo recording for the UI.

Limits: provider formats are tested with fixtures until the manual checks.

## Migration, rollout and recovery

Rolling out the migration (PR-B) follows `tooling/deployment/README.md`:

1. Drain and stop every process of the old build. Stop the coordinator before its relays.
2. Take a backup.
3. Apply the raw-output migration and run the grants again. Raise the coordinator role's connection limit to at least five, for the raw output connection.
4. Start the matching build.

An older build refuses to start on the migrated database. Rolling back across the raw-output migration needs that pre-migration backup.

The VM trailing frame and envelope (PR-C) are optional in both directions, and are sent only to a guest or tool worker that advertised it, so the guest image and coordinator can be upgraded in either order. The runner image must be rebuilt before VM turns carry output.

Storage is bounded by the 5,000-row cap, and the sweep normally keeps it far lower: about 14 days of turns × at most about 330 KiB of text per turn.

## Risks and open decisions

- **Raw output work while retention is on (deferred to PR-E).** While `RAW_OUTPUT_RETENTION` is off, the worker runs no raw output work and opens no raw output connection. Four limits remain for when it is on: the database's and server's connection limits, finalization on the worker's event loop (#533), a cut store's replacement connection, and raw output events written to stderr on the event loop. They are closed in PR-E, as "Turning retention on safely (PR-E)" decides, before retention is switched on.
- **A secret printed by a third-party tool that matches no pattern and no known value.** The rule set is exact values plus patterns, so this can't be ruled out. The dialog note says redaction is best effort for values the app didn't issue. Accepted.
- **A known value printed in pieces shorter than 10 characters, in separate strings or with other text between them.** Matching is by whole value, and the record's last check by any 10-character run of one, so a tool that reformats a secret into short groups can't be caught. Recorded as #431. Accepted.
- **Typical turn sizes are unmeasured.** The budgets and the cap are constants in one module.
- **Codex VM subscription turns keep no text.** Their credentials can change during the turn in ways the app can't observe reliably, so their records are withheld (totals only). Showing their text would need an authoritative credential source, such as one that blocks refresh during a turn. That is left as follow-up work.
- **Decision (2026-12-06): best effort on the Claude VM route.** Every Claude tool worker mounts `claude-store` read-only, and the management process can save a new token during a turn, so a tool could print a token the recorder didn't learn at the start. The recorder reads `claude-store` when the turn starts and again when the record is finalized, and redacts every token it has seen. Every token the app accepts matches `sk-ant-oat01-[A-Za-z0-9_-]{10,2048}` (`credential-http.ts`), and the `sk-ant-` pattern rule replaces any such string, so a token saved and replaced within one turn is caught by the pattern even if neither read saw it. The record is readable only within the session's own read scope. Rejected: withholding all VM subscription text (VM sessions are the main path), and isolating `claude-store` from tool workers (a credential-delivery change outside this one).
- **Open decisions:** none.
