# Session diagnostics

**Purpose** — Trace a failed turn without disclosing private provider data.

**Include** — Rules for diagnostic retention, raw stream bounds, terminal decisions and access controls.

**Exclude** — Read [runtime authority](ARCHITECTURE.md) for supervisor recovery and [Processing](../processing/ARCHITECTURE.md) for input and job ownership.

## Retained failure diagnostics

Session failures use typed application codes to construct a bounded diagnostic before persistence.

Each code has a category (`failures/failure-model.ts`), which gives the summary and recovery unless the code has its own.
Categories follow where a failure came from: the app's own output limits (`agent_output_capacity`, `agent_frame_capacity`) are `resources`; a CLI that stopped (`agent_process_failed`, with its own summary, and `agent_input_closed`) and a failed delivery (`agent_delivery_failed`) are `interrupted`; the provider's own unreadable or missing output is `provider_network`.
A VM guest reports most failures as `agent_turn_failed` with the specific code as its cause, so a failed turn with a cause other than itself takes that cause's category, summary and recovery and keeps the code `agent_turn_failed`, reading as the same failure on a host would.
A failed turn that kept a provider error takes its category, summary and recovery from that error's kind instead (`failures/provider-error-guidance.ts`), whatever cause came with it. The tables there place every kind the contracts list, so a new one doesn't compile until it is placed.
Only a kind that proves a failed connection has the network advice. A kind that names nothing takes what its result type or HTTP status proves, and otherwise says only that the provider gave no cause, in the `internal` category. A connection kind with a refusal's status, such as 429, was answered, so it takes the refusal's advice.
None of this decides whether a turn is retried or how its session settles.
An untyped cause (`agent_unknown`) is `internal`. An `interrupted` failure settles in different states (a host crash `interrupted`, or `failed` when it is the third in a row; the same crash on a VM `failed`, a cancelled attempt `cancelled`, an unconfirmed reap still `running`), and its batch may be paused or archived or the session replaced since, so the stored recovery is the writer's text at the moment of failure, and every read that returns it (the summary read `latestSessionFailures`, for the session list and the history, and the details read `readSessionFailure`, for the lot named by `job_id`, the attempt's own job by default or another lot of its group, in one repeatable-read snapshot as the other two) gives `recoveryFor`'s advice for the session as it is now instead.
`recoveryFor` renders it from the session's continuation. The Processing read, the Agents list and its group lots, and the history read's attempts and their lots carry a `continuation`; the failure summaries they nest and the details read keep the `SessionFailure` shape and use it only to render `recovery`.
It is worked out only by `decideContinuation` (`session/continuation.service.ts`) from facts `readContinuations` reads in the caller's transaction: the session's state; the attempt's committed state, so a cancel the command committed is final before `settleCancelledIdleSessions` writes the row; whether the viewing job still holds the attempt, holds a newer one (replaced) or is back in the queue (history); whether the batch's agents are paused (`agent_batch_pause`) or the batch archived; Start fresh's eligibility, read as if unarchived so an archive doesn't mask a second refusal; and, for a session a message or the queue continues, the runner's own gates, called rather than re-derived: the inbox's `inboxRefusal` for each lot, `deliveryLineages` and `memberBlock` for which lots' items wake a group, `resumeOwed` for a wake with no new message, `resumeWithdrawn` for a queued resume its claim puts back idle, the queued scan's `attemptNotHeld`, and the claim's `claimGate` (`session/claim-gate.service.ts`) or each group lot's `memberClaim`, with a pin check that only looks.
A message continues the `RESUMABLE` states, the queued scan a `queued` one, and only a fresh session a `failed`, `resume_unavailable`, `waiting_for_login` or `cancelled` one; a turn still `running` or `cancelling` waits for its process to be confirmed stopped.
The steps in front come in the order the operator clears them: Resume the batch's agents, Resume archived batch, sign in; `waits_for` names a gate past them (Match, a broken identity, value notices still settling) that queues a message or parks a claim.
A build from before continuations refuses unknown fields, so the three reads leave `continuation` out unless the request declares read level 1 (`api/read-level.ts`).
Seeded PostgreSQL tests (`src/agents/session/session-continuation.integration.test.ts` for lead sessions, `session-continuation-groups.integration.test.ts` for lot groups, sharing `tests/support/continuation.ts`) settle sessions through the runner and the routes.
Each then probes its own copy of the case: what the sweep and a claim do with no message, what one send from each lot does once the steps are cleared (whether the inbox takes it, the sweep enqueues the session, a claim starts a turn, and the turn is given that item, by its ID), and whether the replacement route takes Start fresh.
Every read's continuation is then compared with what was seen; each gate it waits for must be one the case's facts close, and a group case that waits for Match is read again once Match clears.
Other categories show what they stored. A retained diagnostic keeps the category it was stored with; every category and code is one the contracts already list, so an older build still reads it.
The immutable `agent_session_failure` table associates each record with an exact attempt and turn; the API role can read, and only the runner can insert.
Settlement uses a savepoint so a rejected diagnostic write cannot suppress the original failure or prevent capacity release after confirmed reap.

A Codex turn refused for a tool also keeps `refused_tool`: whether it was an item or a request, its type, and an MCP call's server and tool.
`refusedTool` (`failures/failure-model.ts`) reduces each name to the contracts' fixed lists, because a model or provider may have written it; an unlisted name is `unknown`, so an app or invented tool name isn't kept. Its arguments and output never are. A refusal by the MCP server check at admission has none. It is a read level 5 field.

A Claude CLI in a guest tool worker that the kernel kills for memory gives a failed turn caused by `agent_memory_exhausted`, category `resources`.
`AgentChild` (`child/child.ts`) reads the worker container's cgroup v2 `oom_kill` count (`container-memory.ts`) when it starts the CLI, and again on the CLI's own `exit` by a `SIGKILL` the app did not send.
A higher count marks the exit as killed for memory. These rules live in one pure transition function, `transition` in `child/child-lifecycle.ts`, over the child's process, output and failure state; `AgentChild` is its interpreter, which stamps each process, stream, timer and app event with `clock.now()`, stores the next state, then runs the returned effects in order.
A follow-up effect, always the last of its result, applies one more event with a fresh clock reading; the interpreter applies follow-ups in a loop, not by recursion, so a chunk of thousands of lines keeps a flat stack.
Each recorder report runs before the change that follows it, as a follow-up: the memory drain is timed from after the exit's early end is recorded, a chunk is counted and buffered after its report, a refusal or failure is stored after its reports, and the output closes after the unterminated line's report, so a report that cancels, reads or closes sees the turn as it was.
Stdout is framed one line per event (`nextLine`), so each line is recorded and queued before the next is looked at. Every ordering can be tested without a process or real timers.
A read then takes the frames that arrive while the output closes, or for at most 200 ms (`MEMORY_EXIT_DRAIN_MS`), and fails after them; output after that time is discarded.
It doesn't wait for a descendant holding the output open to be reaped. A send after an earlier failure reports that failure, and once the CLI has exited the delivery loop starts no further poll; an item from a poll already under way isn't written.
That is strong evidence, not proof: the count is the container's, and VM-wide memory pressure raises it too, so the operator text speaks of the session running out of memory.
The guest's native turn supplies the reader on the host (`containerOomKills`) for tool workers only. The mark replaces only an `agent_input_closed` failure, which a refused opening can record first, or a CLI killed just after its wait for the exit ran out.
An operator item the dying CLI refuses records no failure, so output it completed first can still name another one, such as a login.
After its usual teardown (stop delivery, then close the child), `turnError` (`session/turn/turn-error.ts`) replaces an `agent_input_closed` result, or an `agent_delivery_failed` from a write the CLI refused (not from polling the inbox), with the memory kill.
Any other failure keeps its code. The guest sends `agent_turn_failed` with the code as its cause, and `sessionFailure` takes the category, summary and recovery from that cause while keeping the turn's code, as for every cause (above).
An older coordinator drops the unknown cause and stores a generic failed turn. A turn recovered by the journal probe keeps its cause when the guest [recorded it](#what-a-recovered-turn-keeps).
Codex sessions don't read the count.

## Raw output records

A host turn's raw output record (`raw-output/raw-output.ts`) is finalized after the turn's settlement commits (a VM turn's in the guest or tool worker, once its terminal frame is sent), and `retainRawOutput` (`raw-output/storage.service.ts`) then stores it in `agent_session_raw_output` (migration `0068`) in a transaction of its own, so storing it can never delay, block or roll back the settlement.
`RAW_OUTPUT_RETENTION` is on; turning it off stops all raw output work in the worker. Settlement reports whether its path keeps a record: a normal settlement and a startup-timeout requeue do, stored with the state settlement committed; a requeue without starting and a stale settlement don't, and the retired-profile, reap-pending and `interruptSessionState` paths never take a capture.
The store inserts only for a session that has reached the turn, and takes no lock a claim waits on; a claim that moves the session on meanwhile leaves the record under the turn that ran.
A row is kept at most once per attempt and turn, and only while the table holds fewer than 5,000 rows (`raw_output_storage_full` otherwise).
It checks the record's shape and size in the app (`meta` at most 4 KiB, `capture` at most 2 MiB serialized), and the table has no `CHECK` constraints and no `jsonb`, so no error can quote a row.
Before binding a record it checks that the session can't log a bound value while it lasts: both parameter-logging limits are `0` and set for the role or database, so a configuration reload can't undo them, neither `auto_explain` nor pgAudit is loaded, and both encodings are UTF-8, as a failed conversion would quote the bytes.
It also forces generic plans so none is built with the values. The worker runs that check once at startup, bounded, and stores nothing if it fails or times out (`raw_output_logging_unsafe`).
The table has no foreign key, so a store takes no lock on the session row that a claim or settlement could wait on. The runner role's grants set both limits to `0` in a step of their own, so a provisioner without that superuser right still grants the rest and logs `raw_output_parameter_logging_unset`.
The whole store, checkout to commit, has a 2-second deadline that the app enforces: every statement is checked against it and the worker's shutdown just before it is sent, and past it the running statement is cancelled. A lock wait takes at most 1 second. Any failure loses only the record, logging a fixed event and at most a SQLSTATE.
The runner role may insert, delete and read only `attempt_id`, `turn_count` and `captured_at`, never the text; the API role may read.
The runner hands the pending record to the worker's raw output writer (`startRawOutputWriter`, `SessionRunnerDeps.rawOutputWriter`) and returns, so a turn's workflow never waits on a store; the writer stores one record at a time, holds at most 8 and drops the rest.
The worker sets it only while retention is on and the startup check passed. The writer, the startup check and the sweep share one connection, `RawOutputConnection`: a single client lent to one caller at a time, opened last at the worker's startup and never replaced.
With retention on, every other connection the worker uses is opened in full and kept first: the turns' pool and the writer's, kept open with no idle timeout, and DBOS's system database pools, which the worker owns and passes to `DBOS.setConfig` and `DBOSClient.create`.
All of that happens before `DBOS.launch()` can recover a turn. The raw output connection then opens only if the login role (whose limit must still allow five: the turns' four and this one), the database and the server each have a connection to spare (`rawOutputConnectionAvailable`).
A statement that fails or is cut, such as one behind a backup's share lock, is rolled back and the connection kept: a store isn't retried, and the next hourly sweep deletes what one run left.
The connection is lost when it ends, its socket fails, a cancel request may still reach it, or it doesn't roll back within `RECOVER_WAIT_MS`. That logs `raw_output_disabled`, fails every caller waiting for it and stops the writer and the sweep; raw output stays off until the worker restarts.
With `RAW_OUTPUT_RETENTION` off, or no room for it at startup (`raw_output_connection_unavailable`), the worker runs no raw output work at all and opens no such connection.
A turn captures only if the writer is running when it starts (`running()`), decided once before its driver runs. A store that finds the connection busy waits within its own deadline and may lose its record.
The agent worker's sweep (`startRawOutputSweep`) deletes records older than 14 days (336 elapsed hours) hourly, in up to 20 batches of 500, each batch bounded at 30 s; shutdown cuts a batch in flight.
Archives keep the table and none of its rows (`dumpArguments` in `operations/pg-tools.ts`). While a turn runs, the recorder only copies and counts: lines are kept raw, the head's chosen by raw size, and nothing is kept once the capture cutoff passes.
Every line is parsed and redacted in `finalize`, once the outcome is fixed (`raw-output/frames.ts`): readable reasoning is redacted like any other text, while the encrypted reasoning in Claude's own blocks and deltas (a `thinking` block's `signature`, `redacted_thinking` data, `signature_delta`) and streamed fragments keep only their size.
Lines go through one worker-wide capture queue (`nextCaptureUnit`) that yields to the event loop at least every millisecond plus one line.
Raw output's events go through a bounded sink (`raw-output/events.ts`) that writes with asynchronous `fs.write` on fd 2, holds at most 64 and counts the rest, so a stalled stderr can't block the event loop.

The API reads records through two routes (`raw-output/reads.service.ts`), each in one read-only snapshot and with the details endpoint's authority: the retained command's actor, target and target context, so a read outside it, or of an unknown attempt, is not found.
`GET /api/v1/agent-sessions/:attemptId/raw-output` lists the attempt's newest 50 turns of `1..turn_count`, each available with its provider, settled state, capture time and `meta`, or unavailable; it never selects `capture`, so a malformed text column can't fail it.
It also gives `failure_turn` when a retained diagnostic is for the current turn. `GET /api/v1/agent-sessions/:attemptId/raw-output/:turn` returns one turn's text with its `meta`; turn 0 or a turn past `turn_count` is not found.
Both read a record older than 14 days, or one whose columns don't make a valid record, as unavailable, whether or not the sweep has reached it, and neither tells an expired record from one never kept.
A row is selected only within the retention period, counted as elapsed hours so a clock change can't stretch it, and only if every column it would return is within the writer's own limits (`provider` and `settled_state` at most 32 bytes, `meta` 4 KiB, `capture` 2 MiB), so an oversized row is never sent to the API.
A selected row is available only if it passes the writer's own checks: its provider and state through `storedKind`, which the writer uses too, its `meta` against the contract and, in the turn read, its text through `assertRawOutputCapture`.
Arguments are checked against their patterns before any query (400); one longer than the router's 128-character parameter limit (`maxParamLength` in `api/server.ts`) is refused before routing, with 414.

Session lists and the history read's attempt headers expose each turn's category, summary, detail availability and recovery, when it failed, the attempt's last status line (however old), and a `cause` built only from the allowlists (`failures/failures.service.ts`): the innermost code that says more than that the turn failed (`agent_turn_failed` and `agent_unknown` don't, nor does a code older than the contracts' `SESSION_FAILURE_CODES`) and the provider's error kind, result type and HTTP status.
A failure with neither has no cause, which the app shows as not recorded. The contracts' `failureCauseText` turns a cause into one sentence.
The details endpoint checks the retained command's actor, target and target context. Legacy records have unavailable details.
Causes are bounded to four and the stored object to 16 KiB; raw exception messages, stacks, stderr, prompts, capability values, SQL and private paths are never serialized.
A persistence failure emits only a correlation ID and a fixed operational event name.

## A VM turn's end

`shared-vm/turns/turn-end.ts` is the one codec for what a VM turn's end carries across each hop. Each sender maps a thrown error to a `TurnEnd` once: its outcome (`done`, `resume_unavailable`, `agent_login_required`, `agent_turn_failed` or a tool-policy refusal), the provider error, a refused tool and the specific cause code.
The guest uses `turnEndOf` (a resume first and bare, then a login by code, then a refusal); the tool worker uses `workerEnd` through `workerFailure` (a resume, then a login by message, then a refusal by code, with a resume keeping its own detail), the order its encoder has always had, so its frames don't change.
Both take the provider error, the refused tool and the cause with the shared `withDetail`. The tool worker's frame (`{ outcome, … }`, sent for a done or failed turn by `serveWorkerTurn` in `turns/worker-turn.ts` and read by its supervisor in `tool-client.ts`), the guest's final frame (`{ done: true }` or `{ failure, … }`, read by the coordinator) and the probe answer (`{ terminalOutcome, … }`) each have their own encoder and reader, and keep the keys and rules older peers expect:

| Envelope     | Sent                                                                                                                                                                                                                                                                         | Kept on receipt                                                                                                                |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Worker frame | a provider error on a failed turn or login; a refused tool on a tool refusal; a cause that differs from the outcome, on any failure, an empty one included. A typed error whose message is `agent_login_required` is a login, and an unavailable resume keeps its own detail | the provider error and cause on a failed turn or login only; the refused tool on a tool refusal                                |
| Final frame  | as the worker frame, but a cause only when non-empty, a login only by its code and an unavailable resume with no detail; a replayed command sends what the journal and its detail record hold                                                                                | the provider error and cause on every failure but an unavailable resume, refusals included; the refused tool on a tool refusal |
| Probe answer | the journal's outcome, with its detail record's fields as the final frame sends them                                                                                                                                                                                         | as the final frame                                                                                                             |

Senders send any typed cause that differs from the outcome, registered or not; only readers check it, so a newer peer's codes reach a reader that knows them.

Readers re-check a provider error against the fixed lists of their own sealed route's provider (an unlisted kind becomes `unknown`) and keep only a registered cause or `agent_unknown`. They re-check a refused tool the same way, on a Codex route only.
A `provider_error`, `refused_tool` or `cause` a reader drops from a turn end is logged as a `turn_end_field_dropped` record with the hop, the field and a reason code (`not_accepted`, `no_provider`, `not_an_object`, `not_readable` or `unregistered`), never its value: in the guest's log for the worker and journal hops, in the coordinator's for the final and probe hops.
Any other key is ignored without a log. A frame whose outcome isn't one of these isn't a turn end, logs nothing, and each reader treats it as before.

### What a recovered turn keeps

The turn's journal holds only its outcome. When a failed turn's final frame carries more, the guest also writes that frame to a detail record beside the entry (`turns/journal-detail.ts`). It does so once the outcome is durable and before it reports, and waits for at most 200 ms.
A probe answer or a replayed command then carries the same fields the lost report did. The record is optional: without a whole one for the same command and outcome, the turn settles from its outcome alone, and the guest logs `journal_detail_unavailable` unless there was simply no record.

## A VM turn cut short

A dispatched turn that ends without a final frame settles only from the turn's journal or the proof that its worker is gone. What cut it short is an explanation beside that and never settles, retries or releases anything.

- **Frame errors.** `Frames` (`shared-vm/frames.ts`) rejects with a `RunnerFrameError`, whose code `frameFailure` maps to a stored failure code. Its log record carries the limit and the size, and never a byte of the frame.

  | Frame error              | Stored as                | When                                                   |
  | ------------------------ | ------------------------ | ------------------------------------------------------ |
  | `runner_frame_limit`     | `agent_frame_capacity`   | a frame, or a tool's reply, is over its limit          |
  | `invalid_runner_frame`   | `agent_protocol_invalid` | the bytes aren't a frame, or not a kind the turn knows |
  | `runner_frame_truncated` | `agent_vm_unavailable`   | the peer went away part-way through a frame            |
  | `runner_disconnected`    | `agent_vm_unavailable`   | the peer went away between frames                      |

- **Refusals and failed inbox reads** (`shared-vm/turns/turn-faults.ts`). The guest's greeting says `turn_faults: 1`. The coordinator then sends `turn_faults: 1` beside the recorded command, and beside a probe, and the guest strips it before hashing the command. A peer of an older build sends and gets the frames it always did.
  - A guest that refuses sends `{ turn_refused: <code> }` when its connection is still open, waits at most a second for the write, then closes. The code is from a fixed list, and any other error is `unclassified`.
  - A refused probe is no answer: the coordinator logs `vm_probe_refused` with the code and asks the next guest, as when a guest only closes.
  - The runner's read of the inbox, for a host or a VM turn, fails only on an error that isn't brief or once brief ones last (`db/brief-failures.ts`: five in a row over at least a minute).
    Until then a timeout or lost connection reads as an empty inbox, and the next poll tries again. The run is logged as `session_inbox_retrying`, then `session_inbox_recovered`, with the attempt.
  - The runner's read of the attempt's state follows the same rule (`session/turn/attempt-watch.ts`), logged as `session_attempt_read_retrying`, then `session_attempt_read_recovered`. When it fails for good, `session_attempt_unreadable` holds the error, and the turn's `agent_cancelled` has a cause. An unconfirmed worker still gives `agent_reap_pending`.
  - A poll whose inbox read failed is answered `{ inbox_read_failed: true }` and logged as `vm_inbox_read_failed`. The guest's adapter records it as a failed delivery, and a turn it decides settles as `agent_delivery_failed`.

- **Storing it.** With the worker unconfirmed, `ResearchReapPendingError.interruption` becomes the cause of `agent_reap_pending`, and the runner logs `session_reap_pending`. With a probe's answer, the coordinator logs `vm_turn_interrupted`.
  A worker confirmed gone keeps the cause on `agent_process_failed`, except for a lost connection, which the worker stopping explains. A cancelled turn keeps none, as the coordinator closed the connection itself.

## A VM turn's raw output

A VM turn's raw output record crosses each hop in a frame of its own, `{ raw_output }`, sent after the hop's unchanged terminal frame (`shared-vm/raw-output-trailer.ts`).
The outcome never waits for it. Each process puts its record in the driver context's `rawOutput` sink, and the caller takes it after the turn returns.

- **Asking.** The guest's greeting says `raw_output: true`. The coordinator then sends `raw_output: { cutoff_ms }` beside the recorded command, only when the runner keeps a record, with the time left to the capture cutoff when it sends.
  Each receiver counts that from its own earlier moment, the guest from its greeting and the tool worker from accepting the connection (its supervisor stamps the cutoff after connecting), so transit and any wait before dispatch only shorten it.
  The guest strips that field before hashing the command, so a recovery probe still matches the journal. A journal-settled or probed turn has no record.
  The guest asks its tool worker only under `INTAKE_VM_RAW_OUTPUT_HANDSHAKE=1`, which the turn keeper (`tooling/deployment/keeper/`) sets from the image's `io.bench-intake.raw-output-handshake` label: `1` on `runner`, `0` on `controlled-lifecycle`, whose fixture worker speaks only the legacy sequence.
  A missing label means off. Every container of a turn runs the image ID that one inspection gave.
- **Sending.** The tool worker and the guest take their record only once their terminal frame is written. They check it and serialize it once (`trailerBytes`), and send nothing when it fails or would pass the frame limit.
- **Receiving.** `isolatedToolTurnAt` (`hop: 'worker'`) and the coordinator (`hop: 'final'`) hand the socket to a lazy `trailerSource` before they return or throw.
  Nothing is read until the sink is taken: on the host, after the runner's settlement commits; in the guest, after its own final frame is sent.
  A sink discarded first closes the socket unread. Once taken, `awaitTrailer` owns the socket: it waits at most 500 ms and never past the cutoff, takes exactly one `{ raw_output }` frame, never throws, and always closes the socket.
  The runner's routine `turnControl.abort()` doesn't cancel it; the worker's shutdown discards the sink.
- **Dropping.** A receiver drops a record that fails the contract check, and one with text unless its route can keep text: `api_key`, or the Claude subscription, whose token the guest puts in the CLI's environment.
  Each drop logs `raw_output_dropped` with its hop and one of `invalid`, `oversized`, `withheld_route`, `unreadable`, `late` and `cutoff`, and changes no outcome.
