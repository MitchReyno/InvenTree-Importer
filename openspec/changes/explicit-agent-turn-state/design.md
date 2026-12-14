# Design assessment

## Context and grounding

### `AgentChild` today

`AgentChild` (`intake-server/src/agents/child.ts`) wraps one provider CLI process group. Its lifecycle is six fields (`failure`, `ended`, `exitSeen`, `killSent`, `exitedForMemory`, `memoryDrainDeadline`), the out-of-memory count at start, and the escalation and drain wake timers, changed from these places:

| Input | What it changes today |
| --- | --- |
| constructor | samples the out-of-memory count, spawns, subscribes |
| `exit` event | `exitSeen`; samples the count again and sets `exitedForMemory` when the CLI ended by a `SIGKILL` the app didn't send; sets `memoryDrainDeadline` and arms the drain wake |
| `close` event | removes the abort listener, so a later abort is ignored; parses a trailing JSON body (`json` framing); `ended`; replaces `agent_input_closed` with `agent_memory_exhausted` or sets `agent_process_failed`; wakes the reader |
| stdout chunk | discarded after a failure or past the drain deadline; otherwise counted, split, parsed and queued, or refused |
| stderr chunk | discarded past the drain deadline; otherwise counted, refused past 128 KiB |
| stdin `error`, spawn `error`, abort (until `close`) | `reject()`: first failure wins, even after a memory exit, the queue is cleared, `SIGTERM`, escalation to `SIGKILL` after 250 ms |
| drain wake timer | wakes the reader, or re-arms itself when it fires before the deadline (#332) |
| `send()` | rethrows a failure; refuses after `close` or a memory exit |
| `next()` | failure first, then queued frames, then the memory exit once drained, then end or a truncated frame |
| `close()` | `SIGTERM`, `SIGKILL` after 250 ms, `ResearchReapPendingError` after 2 s |

Eight call sites construct it: the Claude and Codex session adapters (`session/session-adapters.ts:189,420`), Claude's subscription auth-status check with `json` framing and its probe (`claude.ts:14,82`), the Codex probe (`codex.ts:68`), the Claude and Codex model-catalogue readers (`model-catalog/cli-readers.ts:78`, `model-catalog/readers.ts:186`) and the Codex login (`shared-vm/codex-login.ts:53`). The same code also runs in the guest: the runner image copies `/app` from the app image, and the VM tool worker runs the session adapter from it.

BI-029's plan ([`capture-agent-raw-output` design](../capture-agent-raw-output/design.md), "Recorder taps in `AgentChild`") adds a `RawOutputRecorder`. It counts every stdout and stderr chunk toward `bytes_read` before any filtering; counts as started only once the provider CLI is known to run (its first stdout byte, or the child's `spawn` when `AgentChild` runs the CLI directly); is called on each accepted line, at each refusal branch of `receive` and the stderr limit, for the buffered partial line before `reject()` clears it, for output read after a failure or a drained memory exit, and for an unterminated line at close; and every call is guarded, so a throw marks the record incomplete and detaches the recorder without changing the turn.

Three more BI-029 obligations this change keeps as they are:

- **The record travels through a sink, never on an error.** Each process keeps one `RawOutputSink` per turn, created by its outermost caller and passed down. Writers put the snapshot in the sink; no error carries one and none is retyped. Across a process boundary the terminal frame is unchanged and the snapshot follows it in a separate trailing `{ raw_output }` frame. The receiver passes on or throws the terminal result first, then waits at most 500 ms for the trailer and writes a valid one into its own sink.
- **The outcome is latched before any capture wait.** The host runner classifies the turn's result first, then awaits the sink's pending capture for at most 500 ms before it opens the settlement transaction, so a stalled, late or invalid capture loses only the record and never changes the outcome.
- **The VM capture cutoff is negotiated outside the journaled command.** Only after the guest advertises `raw_output: 1` in its greeting does the coordinator send `{ command, capture_ms }` instead of the legacy packet; the command recorded by `recordChild` is unchanged. This change doesn't touch that envelope, the greeting or the coordinator's dispatch.

### Synthetic lead today

`syntheticLeadTurn` (`session/synthetic-lead.ts`) runs in one function: read the batch; for each unexamined photo, read its items and record an observation per item; group unplaced observations by marking and propose or extend lots, re-planning on a stale reply; mark photos examined; apply Review's removal and revision notices, requeueing lots whose readings or identity they affect; publish each pending lot's identity and, for `/6`, its estimate, keeping a lot with readings hidden by a removal pending for Undo. Between steps it calls `checkpoint()`, which writes `synthetic-lead.json` beside and renames over. The persisted state:

Each field as `synthetic-lead.ts` sets, clears and reads it at the merge base (after #349). This table is the codec's specification; task 1.1 rechecks it against the code before task 2 starts.

| Field | Meaning | Set | Cleared | Read | Invariant |
| --- | --- | --- | --- | --- | --- |
| `observations[version#index]` | one item read on a photo: `null` if recording was refused outright, else the recorded observation | on record (`:643–660`) | never | everywhere a lot's readings are listed | an entry, once written, is never removed, so a retried turn never records an item twice |
| ↳ `lotId` | the lot it was placed in | on forming (`:775`) | never, including after the lot settles | `lotReadings` (`:801–805`), removal requeue (`:886–888`), examined check (`:782–795`) | a settled observation keeps its lot |
| ↳ `unformed` | forming its lot was refused outright | `:768` | never | grouping (`:666`), examined check | never set together with `lotId` |
| ↳ `published` | its lot's identity cited it, or it is left for the operator | `settle` (`:843–845`), except readings hidden by a removal | never | `unpublished`, selection (`:1244–1248`), `observe` (`:488`) | a hidden reading stays unpublished so Undo can bring it back |
| ↳ `operatorEdited` | a read showed the operator edited it | `keepEdits` (`:452–463`), saved at once | never | planning and selection | permanent |
| ↳ `readFrom`, `fromNote` | the text it was read from and whether that was the note | on record | never | note checks (`:544–580`) | absent in older checkpoints, handled where read |
| `lots[key]` | the lot a marking extends | on forming (`:774`) | when a stale reply's fresh read shows the cached lot gone or retired (`:744–747`) | forming (`:678`, `:757`) | — |
| `pending` | lots whose identity is still to publish | on forming (`:777`), `requeue` from removal and stale-proposal notices (`:865–904`) | `settle` with no hidden reading and not held (`:846–848`), so also `drop` | publication loop (`:928`, `:1558`) | a lot with hidden readings or a held fallback note stays pending |
| `identityPublished` | the identity last stated per lot, one key per lot, as `lot@version@cited ids@note sources` | `recordStated` and the `/7` path, each replacing the lot's earlier key (`:1409–1415`, `:1450–1455`) | `forgetStated`: on `drop`, a stale-proposal notice, or a removal it relies on (`:816–820`, `:900–903`, `:1125–1178`) | `stated()` for the skip-if-unchanged check, selection and estimate keys; `citedBefore` (`:472`); removal requeue of lots citing a removed note (`:889–896`); `/6` revision notices requeue every lot holding one (`:875`) | kept after the lot settles, independent of `pending` |
| `examined` | photo versions examined in full | `:600`, `:795`, saved unconditionally after forming (`:798–799`) | never | the unexamined-photo scan (`:511–520`) | filled on load differently for a missing and an older checkpoint |
| `items`, `itemTexts`, `itemFromNote` | each photo version's items, text and text source as first read | first read (`:605–609`), saved at once | never | recording | items never shift after a note edit |
| `estimateSent` | `/6`: each lot's current estimate, its reading and key | after a sent estimate (`:1554`) | `drop`, `forgetRemoved`, `forgetIfHidden` (`:859`, `:1128`, `:1176`) | `estimateOwed` (`:1048–1053`), removal checks | upgraded on load from `estimateFrom` |
| `selectedFrom` | the readings a lot's stated identity was selected from | with each stated identity (`:1414`, `:1454`) | `drop` (`:860`) | selection keeps an unchanged lot's citation (`:1255`) | — |
| `proposalLots` | the lot each current identity proposal is for | `ownIdentity` after a `/7` proposal (`:831`) | `ownIdentity` replaces the lot's earlier entry; `drop` (`:825–828`) | stale-proposal notices (`:900`) | at most one proposal per lot |
| `revision` | the batch revision last seen | after each read and write (`:449`, `:634`, `:717`, `:743`, `:762`) | — | each write's `base_revision` | saved with the next checkpoint, not at once |

Older checkpoints lack `examined`, `readFrom`, `fromNote`, the newer maps or the cited-observation part of `identityPublished`, or hold an earlier release's `estimateFrom`, `estimateDue` and `estimatePending`. On load, a missing `examined` is filled differently for a missing checkpoint and an older one, missing maps are made empty, `estimateFrom` becomes `estimateSent` and the other two are dropped, and counts the quantity contract refuses are dropped (`synthetic-lead.ts:394–423`); `readFrom`, `fromNote` and older identity keys are handled where they are read. Not every save follows a remote write: the item cache is saved on first read, a newly seen operator edit is saved at once, and `examined` is saved unconditionally after forming.

### Settlement today

How each path ends, with BI-029's raw-output rule beside the failure rule:

| Path (BI-029's list) | Where | Failure diagnostic | BI-029 raw output | Slot |
| --- | --- | --- | --- | --- |
| Requeue without starting | `settle` → `requeueUnstartedTurn` | none | none | released |
| Requeue after a startup timeout | `settle` → `requeueStartupTimeout` | none | stored as `queued`, when a snapshot exists | released |
| Reap pending | turn `catch`, own transaction; publishes only if the diagnostic was kept | `agent_reap_pending` | none | kept |
| Retired profile | claim | `agent_profile_retired` | none | none held |
| Normal settlement | `settle` | the turn's diagnostic, except a startup timeout whose attempt is no longer live | stored with the settled state | released |
| `interruptSessionState` | worker restart, held-capacity release | `agent_worker_interrupted` | none | the caller's |
| Stale settlement | `settle`, turn count moved or slot gone | none | none | untouched |

### Complexity

Medium in `AgentChild` and settlement, where event order and transaction order matter; low in the lead, where the work is mechanical but the test file is large; low in the smoke scripts. No new process, protocol, migration or dependency.

## Goals and constraints

The goals are the [proposal's](proposal.md#problem-and-intended-outcome), and the one behaviour change is the [spec delta](specs/processing-agent-sessions/spec.md). Constraints:

- Every refactor preserves behaviour, shown by characterization tests that pass before and after it unchanged.
- The `AgentChild` rules in the proposal's evidence list hold, and each has one owner in the new code (see [Invariants](#invariants-and-where-they-live)).
- BI-029's recorder obligations stay in `AgentChild`, at the same points, and its settlement path list is the only one. Its retention switch, absent-snapshot behaviour, savepoints and statement timeouts are kept.
- The lead's checkpoint file keeps its shape and its write timing.
- Settlement keeps its lock order, publication order and fence retry.
- Nothing depends on where agent settings are sealed (BI-022).

### Rules applied throughout

Nine plan review rounds kept finding cases of the same five classes. Each is one rule here, and every section and task follows it:

1. **Ground each boundary in the code.** A claim about what another module, process, image or change does cites the line or merged plan that does it, and is rechecked when that code changes. A test reaches its state only through the production path it qualifies, never by writing the state directly.
2. **A barrier test proves its barrier.** It checks readiness before the step under test, observes the guarded event from a durable record over an explicit bounded window, keeps every timeout that could produce the same result longer than that window, and has a control or mutation that fails when the barrier is removed. It never decides from a snapshot or rechecks readiness after the event.
3. **Settlement promises only what settlement does.** A scenario's outcome is whatever normal settlement gives for the facts at settlement; it names those facts, and promises no state the runner doesn't guarantee.
4. **Failure precedence is stated, not assumed.** The first failure wins; a scenario that depends on a cause names the absence of an earlier terminal failure or cancellation as a precondition, and a version-skew clause names the release it depends on.
5. **BI-029's contract keeps one owner.** Its recorder taps, sink, trailer and outcome latch stay exactly as its merged plan states; this change moves code around them and never reorders capture before classification.

## Decisions and alternatives

### `AgentChild`: sub-states, one pure transition function, a thin interpreter

A new module, `agents/child-lifecycle.ts`, holds the lifecycle as a record of small discriminated unions:

```ts
interface ChildLifecycle {
  process: { kind: 'running' } | { kind: 'exited'; forMemory: boolean }
  output: { kind: 'open' } | { kind: 'draining'; deadline: number } | { kind: 'closed'; code: number | null }
  input: { kind: 'open' } | { kind: 'refused'; exitDeadline: number }
  failure: NativeSessionError | undefined
  stopping: boolean
  killSent: boolean
  oomKillsAtStart: number | undefined
}
```

`input.refused` exists only from the refused-write PR (task 5). Everything else maps one-to-one onto today's fields, so the refactor can be checked field by field.

One function, `transition(state, event, now)`, returns the next state and a list of effects. Events are the inputs in the table above, each carrying what it needs: `exit` carries its signal and, when the helper `needsOomSample(state, signal)` says so, the count sampled by the interpreter at that moment; every event carries `performance.now()` as `now`. Effects are data: `wake`, `discardQueued`, `terminateGroup`, `armEscalation`, `killGroup`, `armDrainWake(ms)`, `armInputWait(ms)`, and BI-029's recorder calls: `recordStarted`, `recordRead` (every chunk, emitted first, before the transition decides whether the chunk is kept), `recordAccepted` (each accepted stdout line), `recordStderr` (each accepted stderr chunk, as BI-029 taps it), `recordRefused` (each refusal branch, including the stderr limit), `recordPartialLine` (emitted before `discardQueued`) and `recordUnterminated`. The interpreter runs every recorder effect inside BI-029's guard, so a throwing recorder is detached and the transition's other effects still run. The recorder puts its pending capture into the turn's `RawOutputSink`, finalized only after the adapter's result is latched; neither the lifecycle state nor its `failure` value ever carries the record. The function is a `switch` over the event union, so the typed lint rule refuses an unhandled event.

Reads are pure helpers over the state: `sendCheck(state)` and `readStep(state, queued, now)`, which returns a frame, a failure, the end, or wait, in today's order: a failure first, then queued frames, then the memory exit once the output has closed or `now` has passed the drain deadline (whether or not the drain timer has run), then the end or a truncated frame.

Stdout framing (splitting lines, the frame, queue and output limits, `strictJson`) takes one line per transition, through a pure function, `nextLine`, so each line is recorded and queued before the next is looked at, as today. A transition that must apply another event after its effects ends with one follow-up effect, which the interpreter applies next with a fresh clock reading, in a loop rather than by recursion: `stdout` reports the chunk, then `stdoutCounted` counts it against the output limit and buffers it, and each `stdoutLine` (the interpreter's answer to `takeLine`, with its queue's bytes) takes one line. Every recorder report runs before the state change today's code makes after it: a refusal reports, then `reject` drops the refused rest and reports the partial line and the early end, then `rejected` stores the failure and releases the queue; `close` reports an unterminated line, then `outputClosed` closes the output and decides the exit failure. A report that cancels, reads or closes from inside itself therefore sees the turn exactly as today's code shows it.

`AgentChild` keeps its public API and becomes the interpreter: it subscribes to the process, stamps each event with the clock, applies the transition, stores the state and runs the effects in order. `close()`'s reap loop keeps its own 2 s deadline and its repeated `SIGKILL` every tick after 250 ms; each tick is a `reapTick` event whose transition emits `killGroup`, so the app has one path to `SIGKILL`. `stopping` records only that `SIGTERM` was sent and the escalation armed; it never suppresses the reap loop's kills.

Rejected:

- **One flat state enum.** The process, output and input states change independently, for example a failure followed by a memory exit, so a flat enum multiplies into combinations without making them clearer.
- **XState 5.33.5.** See the [proposal's assessment](proposal.md#reuse-and-dependency-assessment). The drain rule compares the clock with a deadline at every output event, which a timer-driven delayed transition doesn't express, and the process wiring stays ours either way.
- **A `phase` field with effects run inline.** Smaller diff, but the ordering rules stay untestable without processes and real timers, which is where the review rounds went.

Accepted: more code than today in exchange for tests that drive every ordering directly.

### Invariants and where they live

| Rule | Owner |
| --- | --- |
| The out-of-memory count is sampled at the CLI's `exit`, not `close` | the interpreter's `exit` listener, which samples before applying the event; `close` carries no sample |
| A memory exit drains for at most 200 ms by `performance.now()`, an early wake re-arms, later output is discarded | `stdout`, `stderr` and `drainWake` transitions and `readStep` compare `now` with `output.draining.deadline`; an early `drainWake` returns `armDrainWake(remaining)` |
| `killSent` is set before every `SIGKILL` the app sends | `killGroup` is the only effect that kills; every transition that emits it sets `killSent` in the same result, and the interpreter stores the state before running effects |
| A memory exit replaces only `agent_input_closed`; `send()` rethrows an earlier failure | the `close` transition; `sendCheck` |
| No delivery poll starts once the CLI has exited | the `exited` getter reads `process.kind`; the Claude adapter's guard is unchanged |

### Refused writes keep the turn's output, for Claude operator messages only

Today a refused write is a failure in two places: `AgentChild`'s stdin `error` handler records `agent_input_closed`, clears the queue and stops the group, and the Claude adapter's delivery aborts the turn. A final frame still draining is lost. A refusal reaches `AgentChild` in one of two sequences, which task 3 witnesses on macOS and Linux:

- **In flight.** A write still in flight when the CLI exits fails in its callback (`EPIPE`), then on the stdin `error` event, then the exit follows. Both notifications arrive. The reverse order (event before callback) is not reached by a real process in task 3; task 4's transition tests drive it as a control.
- **Callback only.** A write started after Node has seen the exit, which destroys stdin, and before the output closes, fails only in its callback (`ERR_STREAM_DESTROYED`); no `error` event follows. A send once the output has closed is refused by `send()` itself, before any write (`child.ts:349–360`), so it reaches neither path. The write itself makes `AgentChild` record no failure and keep the output; only the caller of `send()` sees the rejection. The Claude adapter never starts such a write: its delivery checks `child.exited` with no `await` before `child.send()` (`session-adapters.ts:267–281`). The Codex adapter's delivery has no exit guard, so the rejection can reach `failDelivery`, which aborts the turn (`session-adapters.ts:83–115,449–455,621–635`). It fails the turn only if the rejection wins the delivery's race against `stopDelivery()` (`:101,667`) and the body sees the abort (`:637,657`) before it accepts `turn/completed` (`:646`). When it does, `failDelivery`'s abort also reaches `AgentChild` through the turn signal, whose listener stays until the output closes (`session-adapters.ts:452–457,469`, `child.ts:97–102`), so `AgentChild` records `agent_cancelled` and discards its queued frames. Once the body has accepted completion, its `catch` (`:662`) is behind it, so a refusal during teardown leaves the turn completed. An in-flight refusal is different: the stdin `error` makes `AgentChild` record the failure and clear its queue itself (`child.ts:143`), whichever way the delivery race goes. That Codex path, like a Codex steer in flight at the exit, is #420's, not this change's: task 5 opts in only Claude.

The scope is one kind of write, not the whole child. `send()` takes an option, `{ onRefusal: 'fail' | 'awaitExit' }`, defaulting to `'fail'`, today's behaviour for every call. Only the Claude adapter's delivery write passes `'awaitExit'`; its opening and admission writes, the Codex adapter, probes, logins and catalogue reads keep `'fail'`.

The default path keeps today's split exactly: the write callback only rejects that `send()`, and only the stdin `error` event fails the child with `agent_input_closed`. For an `'awaitExit'` write, whichever of the two notifications comes first applies an `inputRefused` event before the write's promise settles, which latches `input` as `refused`. Once `input` is `refused`, the companion notification is a no-op whenever it arrives, including after the write is no longer in flight; it is never classified by an in-flight marker. On refusal, `input` moves to `refused` with a deadline of `INPUT_REFUSED_EXIT_WAIT_MS` (1 s, named in the module) and no failure: later sends are refused with `agent_input_closed`, output is still read and the process's exit decides as it would without the write. If the deadline passes with the process still running, the child fails with `agent_input_closed` and stops, as today. The wait uses the same clock-and-re-arm pattern as the drain. A failure recorded before the refusal, or a cancellation after it, keeps first-failure-wins.

The Claude adapter's delivery treats a refused write as not delivered: it records that a delivery write was refused and returns `false`, so `onDelivered` isn't called and the push doesn't acknowledge the item. The agent can still acknowledge the item independently, but reading it doesn't: `read_inbox` acknowledges only the cursor or token the agent passes with a request, then returns the next unacknowledged items (`tools/inbox.ts:381–400`, `tools/handlers.ts:3243–3270`). An item the agent fetched without passing its cursor or token back stays pending. So the refusal promises only that the push didn't acknowledge it; and the loop stops polling (its `finished` check becomes "exited or input refused"). It doesn't call `failDelivery` for a refused write; a failed inbox poll still does. After teardown, an `agent_input_closed` error with a refused delivery write becomes `agent_delivery_failed`, which `memoryKillOr` promotes as today.

What is stored, by route. A host session maps `agent_process_failed` and `agent_delivery_failed` to `interrupted`; a VM session's guest reports `agent_turn_failed` with the code as its cause, which settles `failed` (`native-outcome.ts`, `session-runner.ts:1495`). The table gives the turn's own result when it had no earlier failure and its attempt is not cancelled, superseded or replaced before settlement. Otherwise normal precedence decides: a failure the turn already had wins, as `session-adapters.effort.functional.test.ts` pins for a frame-limit failure before a memory kill, and `setSessionState` stores `cancelled` for an attempt no longer running (`session-runner.ts:298–306`), whatever the driver reported.

| After a refused operator write, the CLI… | Today, host / VM | After, host / VM |
| --- | --- | --- |
| wrote a successful result and exits 0 | interrupted, `agent_delivery_failed` / failed, caused by it | no failure; settled as any successful turn: queued if the attempt is still live and the refused item, or other input, is still deliverable at settlement; waiting for input if a question is open; queued if a continuation is owed; finished only with none of these |
| is killed for memory, no further frame | not applicable (no memory reader on host) / failed, caused by `agent_memory_exhausted` | same |
| wrote an authentication error, then is killed for memory (subscription route, where the adapter treats it as a login) | not applicable / failed, caused by `agent_memory_exhausted` | not applicable / waiting for login, as without the write |
| exits non-zero, not for memory, with no earlier terminal error or cancellation | interrupted, `agent_delivery_failed` / failed, caused by it | interrupted, `agent_process_failed` / failed, caused by it; as without the write |
| keeps running past the wait | interrupted, `agent_delivery_failed` / failed, caused by it | same, at most 1 s later |

For BI-029's recorder, output after a refused write is no longer output after a failure, so it is recorded as accepted output rather than counted as refused. Its rule for output after a failure is unchanged.

Rejected:

- **An option on the whole child.** The opening and admission writes use the same `send()`, and their refusal must keep ending the turn at once.
- **The fix for every `AgentChild` user.** Probes, logins and catalogue reads would report output they read after a refused write, changing their results for no reported problem. The Codex adapter has no exit guard on its delivery and no memory reader.
- **Fixing it in the adapter only.** The child discards the output on the stdin error before the adapter sees anything.

Accepted: a CLI that closes its input but keeps running is noticed up to 1 s later than today.

### Synthetic lead: one transition function for the persisted state, phases as named steps

A new module, `session/synthetic-lead-state.ts`, owns the persisted state:

- **Statuses instead of flags.** In memory each observation is `recorded`, `placed` (with its lot), `unformed` or `settled` (still with its lot), and an item whose recording was refused outright is kept as `null`, as today, with `operatorEdited` kept beside its status because it is permanent and independent of it. Each lot key maps to a lot id. Each lot's last stated identity is kept on its own, as today: one key per lot, replaced when a new one is stated, kept after the lot settles and leaves `pending`, and cleared only by the events the table lists.
- **One transition function.** `applyLeadEvent(state, event)` handles the changes the code makes today: `itemsRead`, `observationRefused`, `observationRecorded`, `operatorEditSeen`, `groupPlaced`, `groupUnformed`, `photosExamined`, `lotSettled` (with the readings it keeps hidden for Undo), `lotDropped` (settled in full, its identity, estimate, selection and proposal cleared), `lotRequeued`, `identityStated` (`/6`: replacing the lot's earlier key, with its selection), `identityPublished` (`/7`: one composite event for a successful proposal, which owns the proposal, replaces the key, records the selection and settles the lot), `identityForgotten`, `proposalOwned`, `estimateSent`, `estimateWithdrawn`, `revisionSeen`, `lotForgotten` (the marking's cached lot, when a fresh read shows it gone), `proposalStale` (a stale-proposal notice: the identity forgotten and the lot requeued, saved with the notices) and `noticesApplied` (the save after the notices, made even when they changed nothing). Task 1.1 checks this list against every change the code makes and adds any it missed before task 2 starts. Each event is marked as saved at once or with the next save, matching today's timing: `revisionSeen` and `lotForgotten` wait for the next save, as today. Events that change several fields in one save, such as forgetting an identity and its estimate together, are applied in one `apply` call, which writes once. A `/6` `identityStated` is saved at once, so a failed estimate retries without stating the identity again (`synthetic-lead.ts:1409–1415`). A `/7` `identityPublished` is saved once, after all its changes, as today's one checkpoint in `settle` (`:838–850`, `:1442–1456`); no file holding the new key without the settled readings or the owned proposal is ever written, because the next turn would then take the already-stated shortcut (`:1418–1426`).
- **A store.** `LeadCheckpoint.load()` reads the file, tells a missing checkpoint (fresh start) from an older one without `examined`, applies today's load-time upgrades unchanged, and decodes the flags into statuses; older `readFrom`, `fromNote` and identity-key forms stay as they are, handled where they are read, as today; an unreadable file fails the turn as today. `apply(event)` runs the transition and, for events saved at once, encodes back to today's JSON shape and writes it beside and renames over. The twelve hand-placed `checkpoint()` calls go.

`syntheticLeadTurn` becomes four named steps in order, each a function with explicit inputs and results: `examinePhotos` (read and record), `formLots`, `markExamined` and `publishIdentities`. The latest batch read and the `incomplete` flag are passed between them.

Rejected:

- **A state machine over the phases.** Within a turn the phases run once each, in a fixed order, and never re-enter; a transition function over them would add indirection without removing a flag. The state that crosses turns, and that review kept finding wrong, is the checkpoint.
- **A new checkpoint format with a version.** It would make a rollback unable to read a session's checkpoint, which then fails the turn. The codec keeps the shape.

Accepted: the codec must reproduce how today's code reads odd combinations of flags, which the characterization tests pin.

### Settlement: BI-029's path list as a type, one retention table

A new module, `session/turn-settlement.ts`, holds three pure functions and one effect:

- `classifyTurnEnd(error, signals)`: how the driver ended, from the turn's `catch`: unstarted, startup timeout, reap pending, or ran with the selected error, the next state and a diagnostic intent (its cause, not the diagnostic). It replaces the mapping now inline in `runSessionTurn`. It stays pure: it reads no sink, awaits no capture and reads nothing about raw output from the error. It builds no diagnostic: `captureFailure` still turns the intent into the diagnostic once, at today's boundary before settlement, with its timestamp and IDs, and that same object is passed unchanged through every `retryFenceRefusal` replay, so a replay keeps one diagnostic.
- `settlementPath(end, facts)`: inside the settlement transaction, from the turn's end and what the transaction read (stale, live, startup retries used), one of BI-029's seven paths as a discriminated union. The claim produces the retired-profile path and `interruptSessionState` its own.
- `turnRetention(path)`: the single table above, saying for each path whether the failure diagnostic is kept and whether a raw-output record is stored, and with what state. A new kind of retained data is a new column here.
- `retainTurn(client, path, retained, settledState)`: writes what the table says, using `retainSessionFailure` and BI-029's `retainRawOutput`, each in its own savepoint and with BI-029's statement timeouts, as today. A raw-output record is written only when the table says so, the turn's `RawOutputSink` holds a snapshot and BI-029's retention switch is on; the snapshot is read from the sink, never from the error, and only here. It returns what was kept, so the reap-pending path still publishes only when its diagnostic was kept.

Who owns the type: BI-029 PR-B stores records at two existing branches rather than shipping a path type. This change introduces `SettlementPath` with exactly BI-029's seven rows and moves PR-B's two storage calls onto it, so there is still one list. If PR-B, as merged, already has its own classification, task 7 adopts that instead of adding a second.

The order is BI-029's: `classifyTurnEnd` latches the outcome, then the runner awaits the sink's pending capture for at most 500 ms, outside any function here, then the settlement transaction runs `settlementPath` and `retainTurn`. A capture that stalls, fails or arrives late changes only whether a record is stored.

All four of today's `retainSessionFailure` call sites and BI-029's raw-output call go through `retainTurn`. The requeue helpers, slot release, capability revocation and publication stay where they are, in today's order.

Rejected:

- **Defining our own path list.** BI-029's list was reviewed against the same code; a second list is exactly the drift this item is about.
- **Moving every path into one settlement transaction.** The reap-pending path must keep its slot and commit separately, and the retired-profile path runs inside the claim. Only the decision is shared.

### BI-029 first for the two slices it touches

BI-029 PR-A must merge before the `AgentChild` refactor (task 4), and BI-029 PR-B before the settlement refactor (task 7). The rest of this change doesn't wait.

Why BI-029 goes first: its plan is written and reviewed against today's code. It names `receive`'s refusal branches and settlement's paths, and the refactors here are behaviour-preserving, so they can take BI-029's code as it lands. The other order would make BI-029 re-plan its tap points and storage rule against code that doesn't exist yet. Taking its merged code also means its recorder tests, run with a recorder attached, join this change's characterization net, and its path list arrives as code to reuse.

What this costs: two refactor PRs wait on BI-029. The characterization tests (task 3) are in a new test file, so they can land first without conflicting with PR-A's edits to `child.functional.test.ts`, and PR-A then runs against them too.

If BI-029 stalls, the user can reverse the order for either slice; BI-029's plan would then need its tap points and storage rule re-planned against the new modules.

### Smoke scenarios on the real VM, scripted and opt-in

`smoke.sh` keeps its default mode and its `controlled` mode unchanged, and `INTAKE_TEST_VM_LIFECYCLE` gains four values. `smoke.sh` takes one runner image and starts its relays with it (`smoke.sh:6,57,64,71`), so each mode is a separate run with the one image its table row names. Each controlled target gains a `bench.fixture-target` label naming itself, and `smoke.sh` refuses to start a mode whose image's label doesn't match, so each case's evidence comes from its matching image. Each mode runs process tests from `intake-server/tests/system/process/`, skipped unless the smoke environment selects them, as `shared-vm-cancellation.functional.test.ts` is today.

| Mode | Runner target | What it shows on the real VM |
| --- | --- | --- |
| `capacity` (new) | `controlled-lifecycle` | Two cases, one with each limit binding. Before queueing, a warm-up turn primes the bridge with a real guest greeting, because `bridge.turnCapacity()` reports one until a guest reports its memory; the test reads the reported capacity and refuses to run unless the configuration puts the chosen limit strictly below the other two. VM capacity binding needs a qualification VM whose memory gives a capacity below the relay lanes and the session limit (which is at most eight). Relay lanes binding sets the relay's lanes below both. The test counts two things separately: guest turns admitted (those whose provider start was reported, read as a stored provider session ID) and DB sessions claimed. The occupied turns stay held until the case's own condition is proved. VM capacity binding: the extra session's runner invocation returns `queued` after its bounded slot wait (`session-runner.ts:1238–1246`) without ever claiming: still `queued`, turn count unchanged, no slot, no command recorded, no provider start reported and no failure. Relay lanes binding: the extra session actually claims (`running`, slot held, turn counted), then, finding no lane, is requeued (`queued`, turn count restored, slot released, no command recorded, no provider start reported, no failure). Admitted turns never exceed the binding limit. Only then are the held turns released. A returned invocation doesn't restart itself, so the test drives the queued session again, either by invoking the runner for it, as the admission mode does, or by running the supervisor's wake sweep (`session-execution.ts`, at most one wake per session a minute) and checking that it starts the session. Every turn finishes; no guest container is left in the VM afterwards. Each case has a control with its limit lifted, which must fail its first assertion: the VM-bound case with the runner's `turnCapacity` fixed at the session limit, so the extra session claims; the relay-bound case with the relay's lanes raised to the session limit, so the extra session is admitted |
| `admission` (new) | `controlled-provider` | A fake CLI that answers a control request too slowly for the 45 s admission bound. The tool worker runs it with guest tools (`tool-worker.ts:57`), and the adapter refuses a `system/init` whose tools differ from the sealed manifest's with `agent_tool_refused` before `onStarted` (`session-adapters.ts:226–240`); the fixture reports those built-ins only in its guest modes (`session-agent.cjs:501–505`). So every case runs the fixture in its `guest-tools` mode, reporting exactly the built-ins the sealed manifest passes in `--tools`, and the delay and hold settings are read from their own file, independent of the mode. Always slow: the runner requeues it, the next attempt is driven again, and after `MAX_STARTUP_RETRIES` counted retries the turn fails caused by `agent_admission_timeout`. Slow once: one requeue, then finished. Two turns, proving the gate: the gate guards entry into `runTurn`, before guest demand, and is released when the provider reports its start (`coordinator.ts:803–819,849–852,908–925`). The first fake CLI holds its admission reply until a release marker, inside the 45 s bound. With that reply held, the test checks a free lane for the second route and sees the second turn enter the driver, then watches the second turn's lane over a bounded window: no lane may start for it (its `go`, recorded by a pass-through in front of the coordinator). It then releases the first CLI's admission reply and holds its start report for a second window, with the same check. Then it releases the report and requires its receipt by the coordinator (`onStarted`, which follows `admitted()` at `coordinator.ts:926–927`), so a gate released by the driver's `finally` after a failed first turn can't pass; the first turn then stays held inside its turn. Only after that receipt, and before the gate's own hold on the first turn would expire, the second turn's lane must start, the relay's launch on that lane be logged and that launch's guest be created; it then reaches admission while the first turn is still live; then both are released and finish. The same case with the gate bypassed (`startupHoldMs: 0`) must fail the first window's assertion |
| `gate-cancel` (new) | `controlled-provider` | Cancelling a turn held at the startup gate, beside a sibling held at its delayed admission reply: cancelled, no command recorded, no slot held, the sibling unaffected |
| `greeting-cancel` (new) | `controlled-greeting` | Cancelling a turn whose guest peer was launched but held before greeting: its peer, worker and egress containers removed, no command recorded, the slot released, the sibling unaffected |

The fake provider (`tests/fixtures/session-agent.cjs`) can't choose its behaviour from the turn text, because Claude must answer `initialize` and `mcp_status` before the adapter sends it. The test configures it before spawn instead, with a file in the session's private directory naming the delay for a control reply and whether it applies once. The `controlled-provider` target runs the real tool worker on the Claude subscription route, which returns `agent_login_required` before spawning the CLI unless `/run/claude-store` holds a token (`native-turn.ts:29–45`), and `pair.sh` doesn't create that store (`pair.sh:25–28`). So for the `admission` and `gate-cancel` modes, `smoke.sh` writes a store holding an inert sentinel token (in the form `sk-ant-oat01-smoke-sentinel-token`) with the existing `credentialStore(...).change()` helper (`shared-vm/claude-credential.ts`), as `src/agents/shared-vm/model-catalog.functional.test.ts` and `provider-status.functional.test.ts` already do. It writes the store in the run's temporary directory and copies it into the isolated pairing directory's `claude-store`, owned by uid 1000, before the relays start. No real account or token is read or copied. The fixture records each control request it receives in its session directory, and each case asserts the delayed admission request reached the fake CLI, so a turn refused for login can't pass as a held one. The controlled worker (`tests/fixtures/vm-lifecycle-worker.mjs`) holds a turn by the opening text, which arrives after greeting; the two pre-opening cancellation cases can't use the worker or `recordChild`, which runs after greeting (`coordinator.ts:881`). Their seams:

- **Gate barrier, no production change.** A first turn on the `controlled-provider` target, configured to delay its admission reply, holds the startup gate. A `running` session with no recorded command doesn't by itself show a turn is at the gate, because the same state follows the gate while a turn waits for a relay or greeting (`coordinator.ts:814–816,852,881`). The runner claims the DB slot before it calls the driver (`session-runner.ts:1164–1173`), so a turn still queued, or cancelled before its driver runs, would also launch no container. A container snapshot can't decide the case either: with the gate bypassed the driver still yields at `enterStartup`, and the relay starts the guest asynchronously after the coordinator writes `go` on its offer, so a snapshot taken early passes. The test therefore checks readiness only before the second turn's driver is entered: the first CLI has reached its held admission reply (the fixture writes a marker in its session directory when it receives the delayed request); the session limit and turn capacity leave room for a second DB claim; and the second turn's route has an open offer. It then notes the time, starts the second turn and waits for its call into the driver through the test's wrapper around `bridge.driver` (as `shared-vm-cancellation.functional.test.ts` already wraps it). From that call it keeps an explicit window of 15 s open, with the first CLI still held. Both gate deadlines, `turnTiming.startupHoldMs` (the first turn's hold) and `turnTiming.startupWaitMs` (the second turn's wait), must exceed the whole observation and settlement time, 25 s, as the defaults of 120 s and 180 s do, and so must the first CLI's delayed admission reply; otherwise a gate timeout could wake the second turn and pass as its cancellation. The event it looks for is the second turn's own launch, recorded as it happens rather than read from a snapshot: a pass-through in front of the coordinator stamps each lane's `go`, the relay logs each guest launch with its run ID and lane (`guest_launch`), and the VM's `docker events` records each container `create` (`tool-turn.sh:44–63`). In the normal run no lane may start for the second turn in the window; in the bypass run (`startupHoldMs: 0` through the coordinator's existing `turnTiming` parameter) its lane's `go`, the launch and that launch's `create` must all land within the window, with the first turn still held. Neither run rechecks readiness after that point, since a dispatch takes the free lane and a greeting can reach `recordChild`. In the normal run, once the window closes, the test cancels the second turn while the first CLI is still held. Within a bounded 10 s it must see the second session settle `cancelled`, with its slot released, no command recorded and still no lane started for it, and the first turn must still be held at its admission reply when the second settles. Only then does it release the first turn, so a gated turn that only noticed its cancellation when the gate was handed to it (`startup-gate.ts:55–61`) fails the case. In the bypass run, once its event arrives, the test cancels the second turn and releases the first.
- **Pre-greeting barrier, a fixture in the guest image, no production change.** A coordinator hook can't serve: `turnConnection` is what registers the turn's wait and calls `demand()` so the relay launches a guest (`coordinator.ts:761,788`), so a hold before it cancels a turn that never had a container. The hold sits in the guest instead. One tool turn starts three containers from the same image (`tooling/deployment/bridge/tool-turn.sh:44–63`): `<name>-egress` (`python3 …/guest-egress.py`), the worker `<name>` (`node … tool-worker.ts`), and, once the worker's socket exists, the greeting peer `<name>-peer` (`node … guest-main.ts`). A new runner target, `controlled-greeting`, built from `controlled-lifecycle`, sets as its entrypoint a fixture, `tests/fixtures/held-guest-main.sh` run under `tini`, that execs any command at once unless it is the `guest-main.ts` invocation. Only for that one, while a hold marker exists in `/run/bench-pair` (the peer's read-only mount of the VM-side guest directory, which the smoke tooling writes in the VM), it writes a `held` line to its standard error and waits before running it, so the peer never greets. The test starts the sibling and waits until it has greeted, shown by its recorded command (`recordChild` runs only after greeting, `coordinator.ts:881`); a `running` session is not enough, because that state is set before the guest greets. Only then does it set the marker and start the held turn, noting the time its driver is entered. It takes the turn's container name from the relay's launch on its lane and requires from the engine's event log that `<name>`, `<name>-egress` and `<name>-peer` were each created and started and none has exited, and reads the peer's `held` line from `docker logs`, while no greeting was admitted. It cancels within 15 s of driver entry and requires those three container IDs destroyed within 10 s more, well inside the 45 s tool-worker peer wait (`coordinator.ts:106–114`). A peer wait that expires also leaves the turn's starting guest (`lane-offers.ts:84–103`) and the relay removes its containers (`relay.mjs:517–538`), so only that deadline tells cancellation from timeout cleanup. It then checks no command was recorded, the slot was released and the sibling finished unaffected. As a mutation check, the pre-greeting wait is made to ignore the turn's cancellation (its wait signal keeps only the bridge lifetime), and the test must fail on the removal deadline; the file is restored from a backup copy. The marker is removed before the sibling's or any later turn's peer could need to greet.

`smoke.sh` gets a hard deadline per mode and a stall watchdog that ends the run when no test output arrives for a set time, and it reports which mode timed out.

A read-only sampler script, `tooling/deployment/tests/measure-turn-memory.sh`, records each turn container's cgroup `memory.peak` and the VM's `MemAvailable` at intervals during a run. Measuring real provider turns needs a real batch on the user's accounts, so it is a manual step; the results go on the PR, and the constants change only by the user's decision.

What runs automatically, and where:

- The fast suite, PG and process tiers cover everything except the real VM, as today. CI runs the fast suite and, when a change selects the intake checks, the PG and process tiers.
- The smoke modes are scripted and self-asserting, but run only when a developer starts them against a dedicated qualification VM, with the right runner image loaded. Their output goes on the PR.
- None of them puts a real provider or real memory pressure on the VM.

Rejected: a CI job for the smoke suite (no Lima VM or paired guest in CI), and pointing the smoke suite at the development VM that `pnpm dev` uses (its relays and state belong to the running stack).

## State, authority and failure behavior

```text
             exit(signal, oom?)                      close(code)
  running ───────────────────────▶ exited ─────────────────────────▶ closed
  output: open                     output: open, or draining         output: closed
                                   (memory: until deadline)          (queued frames still readable)

  any state ── stdin error ──▶ 'fail': failure agent_input_closed, stop
                            └▶ 'awaitExit': input refused; fail only if still running at its deadline
  any state ── abort / spawn error / limit ──▶ failure (first wins), discard, stop, escalate
```

No authority, identity or revision rule changes. The session runner's lock order (batch, group jobs, job and attempt, session row), the supervisor fence, the fence retry and the publication hints are unchanged. The lead's checkpoint stays private to the session directory. Failure diagnostics keep their bounds and allowlists.

## Verification strategy

- **`AgentChild` characterization (task 3):** a new `src/agents/child.lifecycle.functional.test.ts` with scripted fake CLIs covering each ordering the transition handles: exit before or after the last output; close before or after a memory exit's deadline; output and error output after the deadline but before the timer; an early drain timer; a failure followed by a memory exit; a write refused by a dying CLI; cancellation; reap of a group that ignores `SIGTERM`; each limit refusal; `json` framing with a trailing body; the last queued frame read after the drain deadline has passed but before its timer runs, then the memory exit on the next read; repeated reap kills. They pass on today's code. With the existing `child.functional.test.ts` and the tests of the eight call sites, they must pass unchanged after task 4.
- **Transition tests (task 4):** table-driven tests of `transition`, `readStep` and `nextLine` with an injected clock and no process: every event in every reachable state, every rule in the [invariants](#invariants-and-where-they-live) table, and an assertion that no `killGroup` effect is produced without `killSent` in the same result. As `AGENTS.md` requires for event-order code, a seeded randomised sequence test drives `transition` and `readStep` through random orders of exit, close, output, refused-write, abort and timer events with a random clock, checking the invariants after each step; from task 5 it includes both refusal notifications.
- **Linux timing runs:** the timing tests need Linux with `docker run --init`, because without it zombie descendants fail the reap check (#332). Tasks 3, 4 and 5 each run the child tests 30 times in `node:24.22.2-bookworm` with `--init` and put a pass, fail and hang table on the PR.
- **Refused write (task 5):** transition tests for the two refusal paths in both orders, an earlier failure, a cancellation and the exit/deadline race. Adapter-level tests with a deterministic fixture that shows the delivery write was attempted and refused before the final frame was read (the archived memory-exhaustion notes record a fixture that seemed to cover this race but never refused the write), asserting that `failDelivery` and `onDelivered` aren't called, for each row of the outcome table. Runner tests assert the stored state and cause per route, and a PG test that the pending item queues the session again after a successful turn. A guest-side check runs on a rebuilt runner image.
- **Synthetic lead (tasks 1 and 2):** the existing 5,601-line `synthetic-lead.test.ts`, whose exact call scripts pin the call sequence and whose seeded sequence tests check the lead's invariants under random Review events, passes unchanged. A new failure-injection test, for a batch with two photos, a shared marking, a `/6` estimate and a stale reply, fails the turn at two kinds of point. After each completed checkpoint, the next turn repeats no write already saved. After a remote write but before its checkpoint (a proposal before `settle()` saves it, an identity before its key is saved), the test records what today's next turn repeats or skips, and task 2 must reproduce exactly that. The item-cache save on first read and the unconditional `examined` save are pinned too. Codec tests decode each older checkpoint shape and a missing checkpoint, and a checkpoint today's lead writes through settlement, a removal and an Undo, checking that a settled lot keeps its stated identity and its observations their lot.
- **Settlement (tasks 6 and 7):** a PG test per path checking the retained failure row, the settled state, the slot, the turn count and when a publication is sent, with retention of raw output on and off, a startup-timeout requeue with no snapshot, and a refused reap-diagnostic insert that publishes nothing, reusing `session-retirement`, `startup-timeouts`, `turn-capacity`, `session-failures`, `supervisor-fence` and `stale-slots` where they already do. With BI-029 PR-B merged, its per-path raw-output tests join them. Pure tests of `classifyTurnEnd`, `settlementPath` and `turnRetention`.
- **Smoke (task 8):** each mode run on a dedicated qualification VM, output on the PR. A dry run of each new process test without the smoke environment shows it skipped, not passed.

## Migration, rollout and recovery

No database migration, contract, wire or guest protocol change. Each PR deploys as an ordinary intake-server change.

- **Rollback:** each refactor PR reverts alone. Checkpoint files written after task 2 have today's shape, so an earlier build reads them.
- **Runner images:** the guest runs the same `AgentChild` and session adapter, copied from the app image into the runner image. PR-C and PR-D each need the runner image rebuilt (`pnpm dev` does this when its stages change) and are checked on a guest. Until a guest is rebuilt it keeps the earlier behaviour: after PR-D, a host with an older guest still discards output after a refused write on VM turns, and a rollback of the host alone leaves the guest's newer behaviour. Neither changes a protocol, so mixed versions work. The controlled qualification targets change in task 8, and the smoke run builds them.
- **Observability:** no new log events. The smoke script prints its own mode and deadline results.

## Risks and open decisions

- **A refactor that changes timing.** Moving effects behind an interpreter could reorder a wake or a kill within one tick. Mitigation: effects run in the order the transition lists them, the invariant tests check order, and the Linux runs check the real timings.
- **The lead's codec misreading an old checkpoint.** A session whose checkpoint the new code reads differently could repeat or skip a write. Mitigation: codec tests per older shape and the failure-injection test; the file shape is unchanged.
- **Concurrent edits.** BI-028 changes publication hints in `session-runner.ts`, BI-022 PR-G2 the claim, and fixes for the lead's known issues the lead. Whichever lands second rebases; the settlement refactor touches the claim only at the retired-profile retention call.
- **Smoke modes depend on the VM's size.** The `capacity` mode reads the turn capacity from the guest's report rather than assuming one.
- **Open decisions** (also in the [proposal](proposal.md#open-decisions-and-assumptions)): recheck the retired-profile diagnostic's context when BI-022 PR-G2 lands; whether to add a controlled memory-kill scenario (#421). The Codex refused-write case stays open as #420.
