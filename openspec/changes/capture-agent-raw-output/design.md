# Design assessment

## Context and grounding

Session turns start the provider CLI in only two places:

- `runClaudeSession` (`session/session-adapters.ts:189`);
- the Codex session adapter (`:420`).

Both go through `AgentChild` (`agents/child.ts`) with line framing. The other `AgentChild` users (`claude.ts`, `codex.ts`, model-catalog readers, `codex-login.ts`) are probes and logins, and this change leaves them alone.

`AgentChild.receive` splits stdout into lines, enforces the frame, output and queue limits, parses each line with `strictJson` and queues it. After a failure it discards everything. The stderr handler only adds up byte counts.

On a VM the CLI runs in a tool worker (`shared-vm/tool-worker.ts`). The worker ends a turn with `{ outcome: 'done' }` or `workerFailure(error)`. The supervisor turns that back into an error with `workerOutcomeError`, the guest's `finalFrame` reports `{ done: true }` or `{ failure, provider_error?, cause? }`, and the coordinator (`coordinator.ts` ~:895) checks each field again before raising `NativeSessionError`. VM frames are length-prefixed JSON of up to 4 MiB (`frames.ts`).

The runner settles a turn in one transaction and inserts its failure with `retainSessionFailure` (`failures.ts`), at four call sites in `session-runner.ts`. The failure read joins the attempt's command and checks actor and target binding (`readSessionFailure`). Grants live in `processing/grants.ts`. `processing/match/sweep.ts` is the existing pattern for a periodic sweep.

Complexity: moderate. There is a new record and a new table, the record goes through one more field on existing frames, two reads are added, and one dialog. No new process, protocol version or dependency.

## Goals and constraints

The goal is to meet the `processing-agent-sessions` requirements added by this change (capture, redaction, VM transport, retention, scoped reads, button and dialog) and the amended `provider-runtime`, `debug-mode` and `ui-design-system` rules. The constraints:

- Capture must never change a turn's outcome, limits or timing. A capture bug may only make the record incomplete.
- Secrets are redacted where they are known: in the process that ran the CLI, before the record crosses any boundary.
- Raw output never reaches logs, failure diagnostics or error responses.
- Each turn's memory and storage stay bounded: at most 256 KiB of stdout text and 64 KiB of stderr text.
- Old and new guests and coordinators work together in any order.

## Decisions and alternatives

### A recorder tapped into `AgentChild`

`AgentChild` takes an optional `RawOutputRecorder`, which only the two session adapters pass. `receive` hands each complete stdout line to the recorder before the limit checks. Two kinds of line get a marker line instead of their text:

- a line over the frame limit: `[line of N bytes over the frame limit]`;
- output still arriving after the child has failed: `[output after the turn failed: N bytes]`.

The stderr handler hands its chunks to the recorder as well. Every recorder call runs inside `try/catch`. An exception marks the record `incomplete` and detaches the recorder, so the turn carries on as before.

How the recorder bounds the record:

- **Head:** whole lines until it reaches 32 KiB.
- **Tail:** a queue of whole lines, with the oldest dropped once the queue passes 224 KiB.
- **Long lines:** a single line longer than its part's budget is cut, with a marker giving the bytes dropped.
- **Gap marker:** `[… N lines, M bytes omitted …]` between head and tail.
- **Stderr:** a 64 KiB tail, cut at byte boundaries that fall on UTF-8 character boundaries.
- **Totals:** bytes and lines seen, kept for both streams.

Markers count against the budgets, so the stored text never goes over 256 KiB or 64 KiB.

Rejected: recording in each adapter after the frame is parsed. That would miss lines `AgentChild` rejects and all of stderr, and both adapters would need the same code.

### Redaction in the recorder

Redaction runs on each line before the line is kept, in this order:

1. **JSON lines.** Lines that parse as JSON are walked as values:
   - a string of 2 KiB or more that is base64 becomes `"[base64: N bytes]"`;
   - Claude `thinking` and `redacted_thinking` blocks keep their type and lose their text and signature;
   - Codex reasoning items keep their type and ID and lose their summary and content.

   The value is then serialized again. The CLIs print compact JSON, so this changes only escaping, and the dialog says lines are shown after redaction.
2. **All text, including stderr and lines that don't parse:**
   - exact-value replacement for the session capability and for environment values of 8 characters or more whose names contain `TOKEN`, `KEY`, `SECRET`, `PASSWORD` or `CREDENTIAL`. The marker names the variable, never the value;
   - patterns for `sk-ant-…`, `sk-…` API keys, `Bearer <value>` and three-part base64url JSON Web Tokens.
3. **Home directory.** The host home directory prefix is replaced with `~`, so host paths don't show the developer's home.

The redaction count is kept on the record. The code lives in its own module (`agents/raw-output.ts`) with no I/O, so tests can call it directly.

Accepted trade-off: pattern redaction cannot catch every secret a tool might print. The secrets the app owns are caught by exact value. The record has the same read scope as the session itself.

### One record shape, checked at every boundary

`contracts` defines `RawOutputCapture`:

- `stdout`: `text`, `bytes_seen`, `lines_seen`, `lines_omitted`, `bytes_omitted`;
- `stderr`: `text`, `bytes_seen`, `bytes_omitted`;
- `redactions`;
- `incomplete`.

The schema sets length limits on both text fields and allows no extra properties. The tool worker adds `raw_output` to `{ outcome: 'done' }` and to `workerFailure`. The supervisor and guest pass it on, adding it to `finalFrame`, after checking it against the schema. The coordinator checks it again and attaches it to the turn result or to `NativeSessionError` as `rawOutput`.

A record that fails a check is dropped, and the receiver logs a fixed event `raw_output_dropped` with a reason code and no content. Even when JSON escaping doubles its size, a record stays well under the 4 MiB frame limit.

Rejected: a separate frame or channel for the record. It would need ordering and acknowledgement work, and the outcome frame already marks the end of the turn.

### A table of its own, written at settlement

Migration `0065_agent_session_raw_output.sql` adds `agent_session_raw_output`:

- key: `attempt_id` (foreign key to `agent_session`) and `turn_count`;
- `provider`, and `outcome` (`done`, `failed`, `interrupted`, `waiting_for_login`);
- `capture` jsonb, with a check of `octet_length <= 786432`;
- `captured_at`.

Each place that settles a turn inserts the record in the same transaction with `ON CONFLICT DO NOTHING`. Today these are the four `retainSessionFailure` sites plus the success path. A retried settlement therefore stores one row.

Grants:

- the runner role gets INSERT and DELETE;
- the API role gets SELECT.

Rejected: putting the record in the `agent_session_failure` diagnostic. That row has a 16 KiB limit, is built only from fixed lists, and exists only for failures.

### Retention by sweep

`startRawOutputSweep` runs hourly beside the match sweep. It deletes rows whose `captured_at` is more than 14 days old, 500 at a time, until none are left. A failed run logs a fixed event, and the next run tries again.

The list read reports a turn with no row as:

- `expired`, when the turn settled more than 14 days ago;
- `not_captured` otherwise.

Turn settlement times come from the attempt's turn record. Task 3 confirms where that lives.

### Two reads with the failure read's scope

- `GET /api/v1/agent-sessions/:attemptId/raw-output` returns `RawOutputTurnList`. It holds the newest 50 turns, each with its turn number, provider, outcome, capture time, totals and availability, and no text.
- `GET /api/v1/agent-sessions/:attemptId/raw-output/:turn` returns `RawOutputTurn`: the stored `capture`.

Both join `processing_attempt` and `command` and check actor and target binding, as `readSessionFailure` does. Out of scope and unknown both return 404. The ID and turn arguments are checked against their patterns before any query.

### One dialog, two entry points

`components/agents/RawOutputDialog.tsx` uses the shared `Dialog` and is titled "Raw output". It has:

- a turn list, with the failed turn marked;
- a stdout/stderr switch;
- a monospaced `<pre>` that scrolls in both directions;
- **Copy**, which copies the visible stream;
- **Download**, which saves `turn-<n>-stdout.jsonl` or `turn-<n>-stderr.txt`;
- a note line with the omitted and redacted counts.

The turn's text is fetched only when the turn is selected. The entry points:

- `SessionFailureDetails` renders a Raw output button whenever it renders a failure, whatever the debug mode. It opens on the newest failed turn.
- `SessionPageHeader`'s debug block renders the button in debug mode when the session has at least one turn.

Rejected: putting raw output inside the Show details panel. That panel is debug-only, and the user asked for the button on failures without debug mode.

## State, authority and failure behavior

Data flow:

```text
CLI ─stdout/stderr─▶ AgentChild ─lines─▶ RawOutputRecorder (bound + redact)
                                             │
                    host: adapter result ◀───┤
                    VM:   worker outcome ─▶ supervisor ─▶ guest finalFrame ─▶ coordinator (re-check)
                                             │
                              runner settlement tx ─▶ agent_session_raw_output
                                                          │            ▲
                                         API reads (actor + target)    hourly sweep (14 days)
```

| Situation | Outcome | Record |
| --- | --- | --- |
| Turn finishes | `done` | stored |
| Turn fails in the adapter or in `AgentChild` | as today | stored, ending at the failing line or a marker |
| Capture throws | as today | stored and marked `incomplete` |
| Record fails a schema check at a VM hop | as today | dropped; `raw_output_dropped` logged |
| Guest without this change, or turn replayed from the journal | as today | none; reads show `not_captured` |
| Cancelled turn | `interrupted` | stored, if the adapter got as far as returning |
| Settlement retried | as today | one row |

The record never leaves the read scope of the session it belongs to, never enters logs, and is deleted by age only. Turning on debug mode changes only where the button shows, never what is stored.

## Verification strategy

- **Recorder unit tests** in `raw-output.test.ts`:
  - head and tail bounds and marker accounting at exact budget edges;
  - long-line cuts and UTF-8 boundaries;
  - each redaction rule, including a value split across stderr chunks;
  - reasoning placeholders for both providers;
  - `incomplete` when an exception is thrown mid-stream.
- **`AgentChild` tests** with a scripted fake CLI:
  - lines over the frame limit and output after a failure appear as markers;
  - stderr is captured;
  - capture leaves outcomes and limits unchanged (existing child tests run with and without a recorder).
- **Adapter tests**: the record is returned on success, and attached on `NativeSessionError` for each failure path.
- **Frame tests**:
  - `workerFailure` and the done frame carry `raw_output`;
  - `workerOutcomeError`, `finalFrame` and the coordinator keep a valid record;
  - an oversized record, or one with an extra field, is dropped and the outcome kept;
  - a frame without the field settles as before.
- **PG-tier runner tests**:
  - each settlement path stores exactly one row, and a retried settlement keeps one;
  - grants allow only the intended role actions;
  - the sweep deletes by age only.
- **Route tests**: list without text, turn text, 404 outside actor or target scope, malformed IDs, `expired` versus `not_captured`.
- **Frontend tests**:
  - button visibility for failed and finished sessions with debug mode off and on;
  - the dialog fetches lazily, copies, downloads, and shows its notes and empty states.
- **Manual evidence on the PRs**: a real Claude session and a real Codex session on the dev VM, one finished and one failed, with the dialog showing redacted output. Before attaching, grep the stored row for the session capability. Each UI PR also gets a demo recording.

Limits: provider output formats are tested with recorded fixture lines, not live CLIs, until the manual check.

## Migration, rollout and recovery

The migration only adds a table and grants. Rollout order is free:

- a new coordinator with an old guest stores nothing for VM turns;
- an old coordinator ignores the new field;
- the runner image has to be rebuilt before VM turns carry output.

To roll back, deploy the previous build. The table stays unread, and a later migration can drop it. Nothing else refers to its rows.

The sweep bounds storage at about 14 days of turns × at most about 330 KiB per turn.

## Risks and open decisions

- **Unknown secrets in tool output.** This is reduced by exact-value redaction of everything the app owns and by keeping the record inside session read scope. Remaining risk: a secret printed by a third-party tool that matches no pattern. It is accepted and stated in the dialog note.
- **Typical turn sizes are unmeasured.** If 256 KiB proves too small to show the failure, the budgets are constants in one module.
- **Open decisions:** none. The retention period, dropping reasoning text and showing the button on failures without debug mode are recorded as proposal assumptions.
