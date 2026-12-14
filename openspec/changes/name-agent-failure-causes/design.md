# Design assessment

## Context and grounding

The [proposal](proposal.md#current-behavior-and-evidence) lists the evidence; this section adds what the decisions depend on.

### Where a VM turn's result travels

```text
tool worker ──{outcome, provider_error?, cause?}──▶ guest supervisor ──{done} | {failure, provider_error?, cause?}──▶ coordinator ─▶ runner
  workerFailure                    workerOutcomeError ─▶ nativeTurnOutcome ─▶ finalFrame          coordinator.ts:892–906
                                                              │
                                                       journalTurn: "digest\noutcome\n"
                                                              │ (connection lost after dispatch)
                                         another peer ──{terminalOutcome}──▶ coordinator.ts:1061–1070 (no cause)
```

The tool worker and its supervisor always run the same runner image: `tool-turn.sh` starts the worker, its egress and the greeting peer from one image (BI-031's design, "Smoke scenarios", and BI-029's "the guest and its tool worker run the same image"). The guest and the coordinator do not: the coordinator is the host build, and the guest comes from a runner image that is rebuilt separately, so that hop must work across versions in both directions.

The guest's journal is a file per turn under the lineage's session directory (`guest-turn.ts:135–136`), written before any provider effect and completed with the outcome (`journal.ts:43–76`). A probe reads it only when the whole file is exactly `digest\noutcome\n` (`journal.ts:29–35`); anything else throws `turn_requires_reconciliation`, which ends that probe, and the coordinator keeps the slot as a pending reap (`coordinator.ts:1072`). The `.reaped` receipt beside it (`guest-turn.ts:145`) is an existing sidecar of the same entry.

### Who decides a turn's error today

| Layer | What it decides | Where |
| --- | --- | --- |
| `AgentChild` | the child's failure: the first one wins (`child.ts:200`); a memory exit replaces only `agent_input_closed` (`child.ts:184–196`); `send()` rethrows an earlier failure (`child.ts:267–271`) | `child.ts`; BI-031 PR-C moves it into one transition function |
| Session adapter | a delivery failure replaces any error (`session-adapters.ts:316–321, 614–617`); an early exit on resume is an unavailable resume (`:322–326`); a refused write or input close becomes the memory kill (`memoryKillOr`, `:342–353`) | inline in each adapter's `catch` |
| Session runner | timeout, worker restart and cancellation replace the error (`session-runner.ts:1476–1484`); the next state follows the code (`:1486–1505`) | the turn's `catch`; BI-031 PR-E moves it into `classifyTurnEnd` |

The delivery loop hands its first failure to `failDelivery`, which aborts a local signal (`session-adapters.ts:180–183, 414–417`). The abort makes `AgentChild` fail with `agent_cancelled` (`child.ts:82`), unless it had already failed, and the Codex body throws the signal's reason at the top of its loop (`session-adapters.ts:591`), before it looks at a completion or error notification it has already received (`:592–609`).

### Category mapping

The category picks the summary and recovery (`failure-model.ts:47–93`) unless the code has its own (`failure-model.ts:169–189`). Every code and its producers, with the change proposed:

| Code | Produced by | Category now | Proposed | Reason |
| --- | --- | --- | --- | --- |
| `agent_login_required` | Claude auth error on the subscription route (`session-adapters.ts:264–272`); Codex `account/read` reporting no account (`session-adapters.ts:505–507`); no subscription relay (`coordinator.ts:1135–1136`) | authentication | keep | |
| `agent_credentials_unavailable` | no producer in `src` today | authentication | keep | |
| `agent_process_unavailable` | spawn error (`child.ts:119`) | configuration | keep | a missing or unrunnable executable |
| `agent_vm_unavailable` | no relay for a tool route (`coordinator.ts:1133`) | provider_network, own text (#298) | keep; also produced at `coordinator.ts:885,1138` | the untyped errors there are the same condition |
| `agent_version_unqualified`, `agent_version_unavailable` | `session-admission.ts:22,160,167` | configuration | keep | |
| `agent_admission_unavailable` | `session-admission.ts:109` | configuration | keep | |
| `agent_admission_timeout` | `claude-session-admission.ts:93`; the runner requeues on it (`session-runner.ts:1470–1474`) | timeout, own text (#303) | keep | regression guard |
| `agent_home_unavailable`, `agent_home_customizations_refused` | `codex.ts:35,37` | configuration | keep | |
| `agent_input_invalid`, `agent_profile_retired`, `agent_host_customization_refused` | the runner's input checks (`session-runner.ts:840,1039,1043,1717`); the claim; no producer | configuration | keep | |
| `agent_policy_refused`, `agent_tool_refused` | admission and the adapters' tool checks | tool_policy | keep | |
| `agent_request_refused` | an error reply to any Codex app-server JSON-RPC request (`session-adapters.ts:480–482`): local requests such as `initialize`, `account/read`, `config/read` and `mcpServerStatus/list` (`:491–543`) as well as thread and turn requests | provider_network | keep | not reviewed here: one code covers local and provider-backed requests, and splitting it is out of scope |
| `agent_protocol_invalid`, `agent_truncated_frame`, `agent_result_missing` | unparseable or cut output and a missing result (`child.ts:98,257,302,363`; `session-adapters.ts:314,612`) | provider_network | keep | the provider's own protocol |
| `agent_turn_failed` | a provider error result or notification (`session-adapters.ts:296–303, 594–609`) | provider_network | keep; a VM turn's cause describes it (below) | |
| `agent_output_capacity` | stderr over 128 KiB, output over the turn limit, queue over its limit (`child.ts:128,229,250`) | provider_network | **resources** | the app's own budget; the cause text already says "larger than the session allows" (`session-failure-text.ts:80`) |
| `agent_frame_capacity` | a line over the frame limit (`child.ts:241,262`) | provider_network | **resources** | as above (`session-failure-text.ts:81`) |
| `agent_process_failed` | a non-zero exit not for memory (`child.ts:195`); a removed worker after cancellation (`coordinator.ts:1048`, which the runner then replaces with `agent_cancelled`) | provider_network | **interrupted**, with its own text | a local CLI that stopped; a host session already settles `interrupted` (`session-runner.ts:1494–1498`) |
| `agent_input_closed` | the CLI's stdin closed (`child.ts:120,273,277`) | provider_network | **interrupted** | the CLI stopped reading, as above |
| `agent_delivery_failed` | a failed inbox read or write (`session-adapters.ts:320,617`) | provider_network | **interrupted** | a host session settles `interrupted`; an inbox read is a database read, not the provider |
| `agent_memory_exhausted` | `child.ts:298`, `memoryKillOr` | resources, own text | keep | |
| `agent_timeout`, `agent_cancelled`, `agent_worker_interrupted`, `agent_reap_pending` | the runner (`session-runner.ts:1450,1478–1482`), the child's abort (`child.ts:82`) | timeout, interrupted | keep | |
| `resume_unavailable`, `invalid_contract`, `evidence_unavailable` | resume checks; contract validation; evidence | configuration, validation, evidence | keep | |
| untyped (`agent_unknown`) | any error without a code | internal | keep | |

Separately, a VM turn reports most failures as `agent_turn_failed` with the specific code as its cause (`worker-outcome.ts:15–33`, `native-outcome.ts:40–44`). Logins, unavailable resumes and the two tool-policy refusals travel as their own outcomes and keep their codes and categories (`worker-outcome.ts:16–23`, `coordinator.ts:166–171`). For the wrapped failures, `sessionFailure` takes the category from the outer code unless the cause is `agent_memory_exhausted` (`failure-model.ts:204–215`), so each of them is `provider_network` on the VM whatever its row above says.

### Complexity

Medium in the codec and the journal, where mixed versions and crash points matter; low in the category table, the precedence function and the decoder summary, which are small pure functions. No new process, dependency, migration, contract or category.

## Goals and constraints

The goals are the [proposal's](proposal.md#problem-and-intended-outcome) and the requirements are the [`processing-agent-sessions` delta](specs/processing-agent-sessions/spec.md) and the [`shared-vm-execution` delta](specs/shared-vm-execution/spec.md). Constraints:

- A first report's final frame keeps its fields and values, and an older coordinator settles it as it does today. A replayed command's final frame gains the recorded detail, an intended change described under "Where it's used".
- The journal file keeps its exact bytes, so an older guest reads every entry a newer one wrote.
- `AgentChild`'s own rules are untouched; BI-031 owns them.
- No new category or code, so an older build still validates stored failures.
- BI-029's rules stay: errors are never retyped to carry raw output, and journal-recovered turns have no raw output.
- The two earlier fixes stay: a busy route requeues with no failure, a route with no relay fails with `agent_vm_unavailable` and its own guidance, and an admission timeout requeues up to `MAX_STARTUP_RETRIES` times before failing with its own guidance.

## Decisions and alternatives

### One turn-end codec for every hop

A new module, `agents/shared-vm/turn-end.ts`, owns what a turn's end carries. It has two parts: shared field normalization, and a rule set per envelope that says which fields each envelope emits and accepts. Today the hops don't agree, and this change keeps every difference rather than unifying them, so the refactor changes no settled result.

```ts
interface TurnEnd {
  outcome: 'done' | 'resume_unavailable' | 'agent_turn_failed' | 'agent_login_required' | RefusalOutcome
  providerError?: ProviderErrorDto
  cause?: string
}
```

`cause` is a string, not a `SessionFailureCode`: a sender sends any typed code that differs from the outcome, registered or not, because a newer peer may register codes this one doesn't know. Only a receiver checks a cause against the registry (`retainedCause`), and only a receiver checks a provider error against its provider's list (`retainedProviderError`), for the provider of its own sealed route. Narrowing what a sender sends would change the frames on the wire.

- Two mappers turn a thrown error into a `TurnEnd`, one per sender, because the two hops never decided the outcome the same way. The guest's is `turnEndOf(error)`, which replaces the mapping in `native-outcome.ts:31–55`: an unavailable resume first and with no detail, then a login by the error's code, then a refusal. The tool worker's is `workerEnd`, which `workerFailure` calls and which replaces `worker-outcome.ts:15–33` in its own order: an unavailable resume, then a login by the error's message, then a refusal by its code, and an unavailable resume keeps its own detail. Keeping the worker's rules is what keeps its frame for a mutated error the same as `main`'s. Both take the detail with one shared helper, `withDetail`: the provider error a `NativeSessionError` carries, and its specific code (`failureCauseCode`) when that differs from the outcome. `turnEndOf` also replaces the two callbacks `nativeTurnOutcome` uses to pass the provider error and cause out (`native-outcome.ts:16–18`), so `nativeTurnOutcome` returns a `TurnEnd`. `ResearchReapPendingError` still escapes, as today (`native-outcome.ts:31–33`, `tool-worker.ts:66`). For an unavailable resume `turnEndOf` gives `resume_unavailable` with no cause. Both hops emit none today: `SessionResumeUnavailable` is a `NativeSessionError` with code `resume_unavailable` (`session-adapters.ts:47–51`), so `workerFailure` omits a cause equal to its outcome (`worker-outcome.ts:28–33`), and `nativeTurnOutcome` returns before setting one (`native-outcome.ts:34–35`).
- Shared normalization: `retainedProviderError` and `retainedCause` (`failure-model.ts:130–143, 281–286`), unchanged. An unlisted provider error kind is still normalized to `unknown`, not dropped, as the spec's "Unrecognized provider error kind" requires.
- Per-envelope rules, each with its own encoder and reader, matching today's code exactly:

| Envelope | Emits (sender) | Accepts (receiver) |
| --- | --- | --- |
| Worker frame `{ outcome, … }`, tool worker → supervisor; a done turn sends `{ outcome: 'done' }` through the same encoder | `provider_error` on `agent_turn_failed` and `agent_login_required`; `cause` on any failure outcome when it differs from the outcome, an empty string included (`worker-outcome.ts:25–33`). The worker alone takes a `NativeSessionError` whose message is `agent_login_required` as a login (`worker-outcome.ts:19`), and keeps an unavailable resume's own message and cause (`worker-outcome.ts:16–33`); `turnEndOf` uses the code and gives a resume no detail, as `native-outcome.ts:34–35, 51` did | on `agent_turn_failed` and `agent_login_required`, `provider_error` and `cause`; on a refusal, neither (dropped, `worker-outcome.ts:53–54`); on `resume_unavailable`, neither |
| Final frame `{ done: true }` or `{ failure, … }`, guest → coordinator | `provider_error` on `agent_turn_failed` and `agent_login_required`; `cause` on any failure outcome when non-empty and different (`guest-turn.ts:276–281`); a replayed command sends the journaled outcome alone | on `agent_turn_failed`, `agent_login_required` and the two refusals, `provider_error` and `cause` (`coordinator.ts:896–906`); on `resume_unavailable`, neither |
| Probe answer `{ terminalOutcome }`, PR-C | the journaled outcome only (`guest-turn.ts:158`) | the outcome only. On an answer naming a known outcome, a `provider_error` or `cause` is dropped and logged with reason `not_accepted`; any other key is ignored without a log, and an answer with an unknown outcome is not a turn end, so nothing on it is logged |
| Probe answer `{ terminalOutcome, … }`, PR-D | the journal detail's fields | as the final frame |
| Journal detail record (PR-D) | as the final frame | as the final frame |

  So a cause on a tool-policy refusal survives the final frame but not the worker frame, and a provider error on a refusal is accepted by the coordinator but not by the supervisor. Task 4 pins these asymmetric cases before the swap; making the hops agree would be a behaviour change and is not part of this one.
- A `provider_error` or `cause` on a turn end that its envelope's rules refuse, or that normalization can't keep (an unregistered cause, a provider error that isn't an object), is dropped, and the receiver logs a fixed event, `turn_end_field_dropped`, with the hop, the field name and a reason code, never the value. Today these drops are silent. Any other key is ignored without a log, as today, and a frame that isn't a turn end logs nothing.
- Each hop keeps its envelope key (`outcome`, `failure`/`done`, `terminalOutcome`), because changing it would break mixed versions.

The coordinator, the guest supervisor and the tool worker call only the codec: `settledFailure` (`coordinator.ts:166–171`) and the inline decoding (`coordinator.ts:892–906, 1061–1070`) go, and `worker-outcome.ts` is folded into `turn-end.ts`.

**Where BI-029's trailer lives.** BI-029's merged plan (at `58f07a32`, its design "One record shape, handed off at every boundary" and task 4) doesn't put `raw_output` in a terminal frame. On a negotiated turn the terminal frame is sent unchanged, and the record follows it as a separate trailing `{ raw_output }` frame on the same connection. If the codec has landed, BI-029 adds that trailer to it as its own optional frame type; if BI-029 PR-C lands first, this change moves its per-hop trailer handling into the codec. Either way the codec keeps the trailer apart from the terminal envelopes, and keeps every BI-029 rule where it runs:

| BI-029 rule | Where it lives in the codec |
| --- | --- |
| The terminal frame never carries `raw_output`; the outcome comes from it alone | the worker and final envelopes are unchanged and have no `raw_output` field; their readers settle without waiting for a trailer |
| A trailer is sent only on a negotiated turn: coordinator to guest through the greeting's `capabilities.raw_output` (or the flat alias) and the `{ command, capture_ms }` envelope; guest to tool worker only under the `io.bench-intake.raw-output-handshake` opt-in | a trailer encoder separate from the terminal encoders, called by the tool worker and the guest only when the turn negotiated it; an unnegotiated turn sends no trailer |
| Before sending, check the record against its schema and serialize it once; send no trailer if either fails or the frame would pass 4 MiB | the trailer encoder |
| Each receiver latches the terminal result first, then reads the trailer through a bounded reader that owns the socket, for at most 500 ms and never past the capture cutoff; a late, partial, oversized, malformed or truncated trailer drops only the capture, with no frame-read recovery, `ResearchReapPendingError` or pending reap | a trailer reader separate from the terminal readers, run by the guest supervisor and the coordinator after the terminal result is returned or thrown |
| A receiver drops an invalid record, and a text-bearing record on a route whose records are withheld | the trailer reader, which takes the receiver's own sealed route as an input |
| A journal-recovered turn has no record | the probe and journal envelopes have no trailer; a replayed command sends none, because the journal-hit branch (`EEXIST`, `journal.ts:50–58`) runs no turn and suppresses capture whatever cutoff the incoming `{ command, capture_ms }` carries |

`raw_output` drops keep BI-029's event, `raw_output_dropped`, and its reason codes; the other fields use `turn_end_field_dropped`. The codec carries the record and never classifies the error by it, so BI-029's rule that no error is retyped holds.

Rejected:

- **One rule set for all envelopes.** Simpler, but it changes which causes and provider errors survive each hop, so it isn't a refactor.
- **One wire envelope for all hops.** Every older coordinator and guest would stop understanding the frames.
- **A TypeBox schema for the fields.** Considered in the [proposal](proposal.md#reuse-and-dependency-assessment); `validate()` refuses a whole value where these fields are normalized one at a time.

Accepted: a module of mostly mapping code, in exchange for one place to add a field and one table of what each hop keeps.

### Journal the detail beside the outcome

The guest writes a failed turn's fields to a detail record next to the journal entry, `<attemptId>-<turn>.detail`, and the probe answer carries them.

- **What.** `digest\n` followed by one JSON line of the final-frame fields, written only when the end has a field. Its size is bounded by a named constant (`MAX_JOURNAL_DETAIL_BYTES`, 4 KiB; the fields are a code and three short values).
- **When.** A new entry point, `journalTurnEnd(path, command, execute: () => Promise<TurnEnd>)`, returns the recorded `TurnEnd`, and the guest uses it. `journalTurn` keeps its signature and string result as a wrapper over it that writes no detail, so `tooling/deployment/tests/guest-restart.sh` and `journal-recovery.sh`, which call it outside the typecheck and run against both the candidate and the rollback image, keep working unchanged. After `execute` returns, the abort check runs once, as today (`journal.ts:68–69`). Then the detail record is published (below). Then the outcome line is appended to the journal and synced, as today (`journal.ts:70–71`). The journal file's bytes are unchanged.
- **Publication.** The record is never written at its final path. Four steps, in order:
  1. Create `<attemptId>-<turn>.detail.tmp-<random>` with `wx` and mode `0o600`, write the whole record and close it after `fsync`.
  2. Rename the temporary file to `<attemptId>-<turn>.detail`.
  3. `fsync` the session directory.
  4. Append the outcome line, as above.
- **The reader's rule.** A reader opens only the exact final name, `<attemptId>-<turn>.detail`, and never a `.tmp-` name. A file reaches the final name only by the rename in step 2, which runs only after step 1's `fsync` succeeded, so any file at that name has confirmed bytes. Confirmed bytes are also checked as described under "Read".
- **A failed step falls back to the legacy entry.** In every case below the guest logs `journal_detail_unavailable` with the step as its reason code and still appends the outcome line, so the entry is complete without detail and recovers as it does today:
  - Step 1 fails (create, write or `fsync`, including a `fsync` that fails after every byte was written): the temporary file is removed, best effort. It is never renamed, so no reader sees it. A temporary file left behind by a failed removal or a crash is never read.
  - Step 2 fails: the temporary file is removed, best effort. The final name doesn't exist.
  - Step 3 fails: the published file's name may not survive a crash, and the guest has already decided the detail is unavailable, so it removes the final file and `fsync`s the directory again, both best effort. None of these outcomes is confirmed: the removal can fail and leave the name, a crash can lose the unconfirmed name, and a crash after a removal whose directory `fsync` failed can bring the name back. So recovery depends only on what a later read finds. A probe or replay that finds a record at the final name that passes the checks under "Read" gets the true cause, since its bytes were confirmed in step 1; one that finds no such record gets the outcome alone, as for an entry without a record. This is the only case where a step failed and a later read may still see the detail: the file's contents are confirmed and only its directory entry is not. The detail I/O takes no abort signal and nothing checks the signal between it and the outcome line, so a cancellation that arrives during it doesn't leave a digest-only entry that today's order would have completed.
- **A failed primary write stays distinct.** An error appending or syncing the outcome line propagates as today, and the two cases differ:
  - A partial append (the line is cut before its newline): the legacy reader's exact two-line match fails (`journal.ts:29–35`), so the entry needs reconciliation. A detail record published beside it is never read.
  - A full append whose `fsync` then fails: the line's bytes may still be visible, so a probe or replay can read the entry as complete, with its published detail. This is today's behaviour for the outcome line (`journal.ts:70–71`) and is a known limit this change keeps: a backward-compatible confirmation would need a format older guests accept, and they compare the file with exactly two lines. The outcome-line format doesn't change.
- **Read.** `recordedEnd(path, command)` reads the journal exactly as `recordedOutcome` does today; only a complete entry is read further. For a failed outcome it then reads the detail record and keeps it only when its first line is this entry's digest, it is within the bound, the JSON line is complete, and the journal envelope's rules accept its fields for that outcome. A missing record gives the outcome alone, silently, since older entries and failed detail writes have none. Any other problem gives the outcome alone and logs `turn_end_field_dropped` with hop `journal`.
- **Crash points.** Stopped before or during publication: the entry has only the digest and needs reconciliation, as a stop before the outcome line does today. Only a temporary file can be partial, and it is never read. Stopped after the detail but before the outcome: the same. Stopped after the outcome: the entry is complete, with its detail when that was written.
- **Where it's used.** The probe answer is `{ terminalOutcome, … }` with the detail's fields (`guest-turn.ts:155–156`), and the coordinator's probe branch reads it with the probe envelope and throws the rebuilt error. A re-sent command that finds its journal (the `EEXIST` path, `journal.ts:56–58`) now returns the recorded detail too, so its final frame carries it; today it carries none (`guest-turn.ts:164`). It never sends a raw-output trailer, even when a newer coordinator resends it in a negotiated `{ command, capture_ms }` envelope: the journal-hit branch runs no turn, so there is nothing to capture, and it suppresses capture explicitly rather than relying on a missing cutoff.

  **Replay detail is not gated by the coordinator's version.** An older coordinator already decodes `cause` and `provider_error` on a final frame (`coordinator.ts:892–906`), so a replayed frame with detail settles there as the original first report would have: a replayed admission timeout is requeued as a startup timeout while its retries remain, and once they are spent fails with `agent_admission_timeout` (`session-runner.ts:1470–1474`), rather than being stored as a generic failed turn, as today; a replayed memory cause keeps `resources`, which an older coordinator already gives it (`failure-model.ts:204–214`). This is an intended change on every coordinator, chosen over gating because:

  - The replayed frame carries the same fields and values the first report did, which every coordinator already allowlists; the settlement it gets is the one the turn earned, and today's generic failure is the loss this change fixes.
  - Gating would need a new capability exchanged between guest and coordinator only to keep a known-lossy result on older hosts.
  - The requeue it enables is bounded by `MAX_STARTUP_RETRIES`, and an admission timeout means the CLI took no input, as with a first report.

Because the recovered error is the same as the final frame's, the runner settles it the same way: a recovered admission timeout is requeued as a startup timeout (`session-runner.ts:1470–1474` reads the cause), and a recovered memory kill is `resources`. Both are in the spec delta.

`journalTurnEnd` takes its file operations through an injectable parameter defaulting to `node:fs/promises`, so tests can fail any publication step, or abort during it.

Rejected:

- **A third line in the journal file.** An older guest compares the whole file with exactly two lines (`journal.ts:31`). After a runner image rollback every entry with a cause would need reconciliation, which keeps its slot as a pending reap.
- **A versioned JSON journal.** The same rollback problem, plus reading two formats forever.
- **Failing the turn's journal when the detail can't be written.** The detail is optional; losing it must not lose the outcome.
- **Recording the cause on the host when the final frame arrives.** The probe exists because that frame never arrived.
- **Journalling raw output.** BI-029 decided recovered turns have none; the detail record holds only the small fields.

Accepted: a second small file per failed turn in the session directory, with the same lifetime as the journal (nothing deletes either today).

### One function decides a session turn's error

Today the adapter infers what happened first from which error it caught. Instead, each adapter records the first failure and its source when it happens, and one pure function maps that record to the turn's result after teardown. The change is limited to how a delivery failure ranks against the turn's other results; everything else the adapters check, including the output drain after a success, stays as it is.

**The record.** A new module, `agents/session/turn-error.ts`, holds `TurnEnding`, a first-wins latch of the turn's first failure. The first call to `record(source, error)` is kept and later calls are ignored. Sources:

| Source | Recorded when | Result |
| --- | --- | --- |
| `provider` | the body raises a failure from the CLI's output: a failed result or terminal notification, an authentication error, or a protocol or tool-policy refusal raised from a frame, before or after a success result. Claude records when the body reads the frame; Codex records when the body rejects the `turn/start` reply, or, once that reply is validated, when it interprets a failed `turn/completed` or a terminal `error` notification. The pump only queues notifications, as today (`session-adapters.ts:443–483`), and the body interprets them after the start reply (`:570–609`), so a notification received earlier, failed or successful, can't mask a refused or malformed start reply | the error the body raises |
| `child` | the child's own failure is observed: by the body through `next()` or `send()`, or by the delivery loop when its poll or write fails and the child has a recorded failure at that moment | the child's failure |
| `body` | the body throws an error nothing has recorded, such as `agent_result_missing`, an admission failure or a resume that exits before init; the adapter's `catch` records it before teardown awaits the delivery, which is when both adapters select it today (`session-adapters.ts:310–332, 611–623`) | the body's error |
| `delivery` | the delivery's inbox read fails, or its write to the CLI is refused, and the child has no recorded failure at the moment the loop records it; with whether it was a refused write | the delivery error |

When the delivery loop's callback handles a failure, it checks `succeeded` first: after a success the failure is only the fact `lateDelivery` (below), and the callback neither looks at the child nor records in the latch. This keeps Codex's teardown after a success: `stopDelivery()` waits for a pending inbox read (`session-adapters.ts:79–100`), so a read that rejects while Codex closes the child (`:590–623`) can't latch a child failure nothing else would read. Claude's drain is unchanged, because its body still observes the child's failures itself through `next()`. Before a success, whether the child has a recorded failure is read from the child, through a read-only accessor, when the delivery loop records its failure, after the poll or write has settled, never from a sample taken before it began. The child records a failure before it wakes its reader (`child.ts:199–218, 240`), so a failure recorded while a poll or write was in flight, such as `agent_frame_capacity`, is seen even if the body hasn't read it yet. It is not inferred from the error the delivery caught. BI-031 PR-C's state keeps that failure as `state.failure`, so the accessor survives its refactor.

Four facts sit beside the latch and never compete in it:

- **A provisional success.** When the body reads a success result, it sets `succeeded`: Claude on its `result` frame with `subtype: 'success'`; Codex on a completed `turn/completed`, interpreted only once the `turn/start` reply has been validated (`session-adapters.ts:570–574`), since its pump can receive the completion while `result()` still waits for that reply. That is not a terminal record. The Claude body still stops delivery, ends the CLI's input and keeps reading and validating output to the end (the drain), and the turn still ends with `agent_result_missing`, `agent_process_failed` or any other failure the drain, the exit or the child records afterwards, as today (`session-adapters.ts:277–332`). Codex keeps its existing teardown: once the body interprets a successful completion it stops reading, stops delivery and closes the child (`session-adapters.ts:590–623`), so nothing it does after that records a failure, as today. Any error the body throws defeats `succeeded`. The one thing `succeeded` changes is a delivery failure that comes after it: that is kept as the fact `lateDelivery`, never enters the latch and doesn't abort the local signal, so it can't cut Claude's drain short or hide a later failure.

  That guarantee covers an inbox-read failure on its own. A write the CLI refuses is different: its stdin `error` fails the child independently of the delivery loop (`child.ts:120`), which clears the queued frames and stops the CLI (`child.ts:199–206`), so a frame still queued, such as a later tool-policy refusal, is lost. On Claude, until BI-031 PR-D, the drain's next read then fails with `agent_input_closed`, and row 4 gives a late refused write `agent_delivery_failed`. That is today's result when the delivery loop sees the refusal; when stopping won first, today's result is `agent_input_closed`, and this change deliberately replaces it (next fact). Only with PR-D's `awaitExit`, where a refused delivery write no longer fails the child, does the drain continue past a late refused write, and PR-D enables it for Claude operator writes only. Codex keeps the default path after both changes. A `turn/steer` write refused before the body interprets the completion is `agent_delivery_failed`: row 4 when the child's `agent_input_closed` is recorded first, row 3 when the delivery records first. Today that is the result only when the delivery loop handles the refusal before the body reads the closed input; when the body reads it first, today's result is `agent_input_closed` and a host session settles `failed`, which this change replaces (next fact). One refused after the completion arrives during teardown, when nothing reads the child, so the turn stays successful, as today.

- **A refused write, recorded at the write boundary.** The adapter's delivery write function sets `refusedWrite` itself when its `send()` rejects. That doesn't depend on the delivery loop: `stopDelivery()` can resolve its stopping promise before an in-flight write rejects (`session-adapters.ts:83–100, 305–307`), and then the loop's `catch` never sees the refusal while the stdin error still fails the child (`child.ts:120`). With `refusedWrite`, row 4 still tells that `agent_input_closed` apart from any other input failure.

  **This changes settlement in two orders.** Today, when stopping wins, `deliveryFailure` is never set, so the turn fails with `agent_input_closed` (`session-adapters.ts:316–332`) and a host session settles `failed` (`session-runner.ts:1495–1504`). The same happens on either adapter, before a success, when the stdin error reaches the body before the delivery loop handles the refused write: the body's `agent_input_closed` is selected because `deliveryFailure` isn't set yet. When the loop handles the same refusal first, the turn fails with `agent_delivery_failed` and a host session settles `interrupted`. Row 4 gives all three orders `agent_delivery_failed`, so a host session whose refused write lost either race now settles `interrupted` rather than `failed`. That holds on the default refusal path; once BI-031 PR-D makes a Claude operator write wait for the CLI's exit, the same Claude turn succeeds with its item still pending, and task 3.5 switches the deployed-route assertions. This is intentional, chosen over preserving today's result because:

  - The CLI refused the same operator write in both orderings. Which promise settled first is timing, not a different failure, and preserving it would need one more fact recorded only to reproduce a race.
  - `interrupted` keeps the session resumable with the unacknowledged item still pending, where `failed` ends the session over a write the operator can deliver by resuming.
  - Nothing else moves: on a VM both codes are causes of `agent_turn_failed`, which settles `failed` either way; after PR-A both codes are in the `interrupted` category; and row 8's memory promotion covers both.

  The spec delta's scenario "A Claude write refused after delivery stopped" states the change, and a process-tier regression forces stopping to win and pins both the code and the host state (task 3).

- **External abort.** The runner's signal (cancellation, deadline, worker stop) isn't arbitrated here. The adapter passes the body's error through, and the runner's override (`session-runner.ts:1476–1484`, BI-031's `classifyTurnEnd`) decides, as today. The Codex loop checks the external signal at the top of its loop as today and checks the latch separately, instead of one combined `turnSignal.throwIfAborted()` (`session-adapters.ts:591`).
- **A non-aborting write refusal** (BI-031 PR-D). A refused write with `onRefusal: 'awaitExit'` is recorded as a fact, `refusal`, not as a delivery failure, and doesn't end the turn. It matters only if the refusal's wait expires, below.

**The mapping.** `turnError(ending, facts)` runs once after teardown (stop delivery, then close the child):

| # | Recorded first, and facts | The turn's result |
| --- | --- | --- |
| 1 | nothing recorded, the body threw nothing, `succeeded` set, whether or not `lateDelivery` or `refusedWrite` is set | no failure; an undelivered item stays pending, as BI-031's refused-write table already has for its case |
| 2 | `provider` failure | that error, with its provider error and cause |
| 3 | `delivery` | `agent_delivery_failed`, whatever the body threw after the abort it caused |
| 4 | `child` `agent_input_closed`, with `refusedWrite` set (Claude before BI-031 PR-D, including a write that rejected after stopping won; Codex before its success) or a `refusal` fact whose wait expired with the CLI still running (Claude after BI-031 PR-D) | `agent_delivery_failed`, as BI-031 PR-D specifies; as today only when the delivery loop handled the refusal first. When stopping won, or the body read the closed input first (either adapter, before a success), today gives `agent_input_closed` and a host session `failed` (above) |
| 5 | `child`, any other failure | the child's failure |
| 6 | `body` | the body's error, so an inbox read that fails during teardown after it can't replace it |
| 7 | the result is `agent_process_failed`, the turn was a resume, and it ended before its init (Claude only; Codex maps its resume refusal inside its body, `session-adapters.ts:522–524`) | `SessionResumeUnavailable` (today `session-adapters.ts:322–326`) |
| 8 | the result is `agent_input_closed`, or `agent_delivery_failed` from a refused write (row 3 with a refused write, or row 4), and the CLI was killed for memory | `agent_memory_exhausted` (today `memoryKillOr`) |

A failure recorded after `succeeded`, such as a tool-policy refusal in a later frame or a non-zero exit, takes rows 2 to 5 as it does today; `succeeded` never turns a recorded failure into success. Rows 7 and 8 apply to the result of rows 1 to 6. Row 8's input under row 4 can't occur in practice, since a CLI killed for memory has exited before the wait expires, but the rule is the same as BI-031's ("which `memoryKillOr` promotes as today").

What this gives for a refused write, before and after BI-031 PR-D:

| The CLI, around a refused operator write | Before PR-D (the refusal is a `delivery` failure) | After PR-D (the refusal is a fact) |
| --- | --- | --- |
| wrote a successful result first, and its output and exit then pass the drain's checks | `succeeded`, then the stdin error fails the child and the drain reads `agent_input_closed` with `refusedWrite` set: row 4, `agent_delivery_failed` (as today when the loop handles the refusal first; a change from `agent_input_closed` when stopping won) | `succeeded`, the drain continues: no failure |
| wrote an authentication error first, then was killed for memory | `provider` login: waiting for login | the same, BI-031's "earlier authentication result wins" |
| was killed for memory with no earlier result | `delivery`, refused write, memory: `agent_memory_exhausted` | `child` memory exit: `agent_memory_exhausted` |
| exits non-zero, not for memory, with no earlier result | `delivery`: `agent_delivery_failed` | `child`: `agent_process_failed`, as BI-031 specifies |
| keeps running past the wait | not applicable (no wait) | row 4: `agent_delivery_failed` |

**Where this sits next to BI-031.** Three layers, each taking the one below as input and never deciding it again:

| Layer | Owner after both changes | Decides |
| --- | --- | --- |
| Child | BI-031's `AgentChild` transition function | first failure wins; a memory exit replaces only `agent_input_closed`; `send()` rethrows the failure; the refusal's wait |
| Turn | this change's `TurnEnding` and `turnError` | which of provider, child and delivery failed first, and that a delivery failure after a success doesn't count; the resume mapping; the memory promotion of a refused write |
| Settlement | BI-031's `classifyTurnEnd` and retention table | timeout, worker restart and cancellation overrides, the next state, what is retained |

If BI-031 PR-D merges first, this PR moves its adapter rule into row 4 and records its refusal as a fact; if this PR merges first, PR-D records the fact and passes `awaitExit`. Whichever merges second runs the four cases of the table above after PR-D, on the Claude adapter: success, earlier authentication failure, memory kill without an earlier result, and the wait expiring.

Rejected:

- **Infer the order from the caught error's code** (this plan's first version). A body error that isn't the abort's own code doesn't prove it came first, and a buffered success could bypass a delivery failure.
- **Fix each adapter's `catch` in place.** Two copies of the same rule, which is how it went wrong.
- **Decide it in `AgentChild`.** The child doesn't know about the inbox, the delivery loop or resumes, and BI-031 keeps it to process events.
- **Decide it in the runner.** On a VM the adapter runs in the guest, and only the guest knows the delivery facts; the runner sees the error after the codec.
- **Keep the delivery error as the cause of `agent_delivery_failed`.** `failureCauseCode` reads one level (`failure-model.ts:273–278`), so on a VM the reported cause would become `agent_input_closed` and lose that a delivery failed, and an inbox read's error is untyped anyway.

Accepted:

- A provider failure the body has already raised keeps winning, as today: both adapters select the body's error in their `catch` before teardown awaits the delivery (`session-adapters.ts:316–321, 614–617`), so the latch only makes that rule explicit. Two orderings change, both on host inbox reads. A child failure the delivery's callback handles before the body has read it settles as the child's failure, a host session `failed`, rather than `agent_delivery_failed` and `interrupted`. A success that came first, followed by an inbox read failing during Claude's drain, settles as a successful turn with its undelivered item still pending, rather than `agent_delivery_failed` and `interrupted`; on Codex that ordering already succeeds. The spec delta says so.
- On a VM, a failed host inbox read is not arbitrated: the coordinator throws before replying and closes the connection (`coordinator.ts:955–960, 1031–1033`), and the guest treats the lost reply as an abort and doesn't append its outcome (`guest-turn.ts:188`, `journal.ts:68–69`), so the turn settles through the journal probe as today. A versioned inbox-failure reply would fix it, but it is a protocol change across both relay paths and mixed versions; it is registered as #424.
- A Claude write refused after stopping won, and a write on either adapter refused before a success whose closed input the body reads before the delivery handles the refusal, settle as `agent_delivery_failed`, a host session `interrupted`, rather than today's `agent_input_closed` and `failed`; see "A refused write, recorded at the write boundary". The spec delta says so.
- One read-only accessor on `AgentChild`.

### Categories: let a VM cause describe its turn, and five remaps

- **A VM cause describes its turn.** `described()` (`failure-model.ts:207–215`) uses the cause's category, summary and recovery for any `agent_turn_failed` with a cause other than itself, not only `agent_memory_exhausted`, and keeps the code. A turn with a provider error keeps `agent_turn_failed`'s category: the provider error is the more specific fact there (in practice the two don't occur together, since a provider error's cause is the outcome itself, `worker-outcome.ts:25–32`). An `agent_unknown` cause gives `internal`, which today reads as a provider connection problem. `DESCRIBING_CAUSES` goes.
- **Five remaps**, from the table above: `agent_output_capacity` and `agent_frame_capacity` to `resources`; `agent_process_failed`, `agent_input_closed` and `agent_delivery_failed` to `interrupted`. `agent_process_failed` gets its own summary naming the CLI stopping. Its stored recovery keeps its own text; every read of an `interrupted` failure, summary and details alike, gives the advice for the session as it is then ([#490](https://github.com/MitchReyno/InvenTree-Importer/issues/490)), rendered from the session's continuation (below). A message continues an `interrupted` session in a live batch below the crash limit, and a `failed` one, or one at the limit, needs a fresh session.
- **Typed no-connection errors.** `noConnection` (`coordinator.ts:1126–1139`) returns `agent_vm_unavailable` for a route that is neither a tool worker nor a subscription, in place of the untyped `paired_guest_unavailable`, and so does the check that the claimed connection is still open before sending (`coordinator.ts:884–886`). Both settle `failed`, as the untyped error does today.

The admission timeout and the busy-route requeue are untouched: `failureCauseCode` and `SessionCapacityUnavailable` are not changed, and the regression tests pin both.

Rejected:

- **New categories** such as `process` or `limits`. A contract change, and an older build would refuse stored failures that use them, as the memory change found (archived design, "Migration, rollout and recovery").
- **Rewriting stored failures.** A stored diagnostic is a record of what was reported; it keeps its category.
- **Moving `agent_protocol_invalid`, `agent_truncated_frame` or `agent_result_missing`.** They come from the provider's own output, which `provider_network` names ("The provider connection or protocol failed").

### The decoder summary names the cause

`stop-report.ts` gains `stopSummary(report)`, and `media-main.ts:48` prints it in place of the fixed line: `Development decoder stopped: <code, errcode or name>: <message>. Inspect retained commands.`, or `Development decoder stopped for an unknown reason. Inspect retained commands.` for a thrown non-error. It uses the same bounded fields as the JSON line before it (`stop-report.ts:29–49`) and never the stack, so it shows nothing new.

`stopReport` bounds field lengths but keeps newlines and terminal control characters. `JSON.stringify` escapes newlines and the other C0 controls in the JSON line, but leaves DEL and C1 characters raw; a plain interpolation would escape none. So `stopSummary` separately escapes every C0 control, DEL and every C1 control, newlines included, as `\uXXXX`, and the summary is always one line. The JSON line is unchanged.

Rejected: advice per known cause. The cause of the crash under load is not known; naming it comes first.

### Order against BI-029 and BI-031

| This change's PR | BI-029 (`capture-agent-raw-output`) | BI-031 (`explicit-agent-turn-state`) |
| --- | --- | --- |
| PR-A categories | Independent: BI-029 doesn't change the failure model | Independent: BI-031's settlement table retains diagnostics, it doesn't categorize them |
| PR-B turn error | Edits the same adapter functions as BI-029 PR-A (its recorder); either order, the second rebases | Either order with BI-031 PR-D: its refusal becomes a fact and its rule becomes row 4, and whichever merges second runs the four refused-write cases; needs the child's read-only failure accessor, which BI-031 PR-C keeps |
| PR-C codec | Either order; BI-029's task 4 already allows both. Codec first is preferred, so the trailer is added once; if BI-029 PR-C merges first, this PR moves its per-hop trailer, negotiation and bounded reader into the codec's trailer frame type, leaving the terminal envelopes unchanged | Independent: BI-031 leaves the coordinator's turn lifecycle alone |
| PR-D journal | After this change's PR-C. Keeps BI-029's rule that a recovered turn has no raw output | Both modify "Memory exhaustion is its own failure"; whichever syncs its spec second merges the two blocks |
| PR-E decoder | Independent | Independent |

Why codec first is preferred: BI-029 then adds its trailer once rather than at each hop. BI-029's task 4 (at `58f07a32`) already names this codec and supports either order, so no change to its plan is needed. If BI-029 PR-C lands first, this change moves its already-written trailer handling into the codec, and the codec's characterization and trailer tests cover it.

**Merging the two spec blocks.** BI-031 changes the requirement text ("unless output the CLI completed before the kill names another failure first") and the scenario "A write to the dying CLI fails first"; this change changes "The final report is lost" and the older-coordinator line of "The CLI is killed for memory". The edits don't overlap, so the merged block takes BI-031's text and that scenario, and this change's versions of those two scenarios. This change's own refused-write scenario, in "A delivery failure doesn't replace an earlier result", carries the same exception as BI-031's text: an authentication result the CLI completed before the kill wins, so the two specs agree.

### The server works out how a session continues

Two review rounds of [#490](https://github.com/MitchReyno/InvenTree-Importer/issues/490) found advice worked out from part of the facts: the frontend and the failure reads each derived it from the session state and a few batch flags, and each round found a gate they missed (a committed cancel before the sweep, a requeued lot, a held group lot, a refused Start fresh). So the server alone decides. `decideContinuation` (`intake-server/src/agents/session/continuation.ts`) takes the facts, and `readContinuations` reads them in the caller's transaction. Round 3 found that even the server re-derived the runner's gates from membership and hold flags, so a lot the inbox took could still be parked by delivery or the claim. `readContinuations` now asks the runner's own predicates instead (below). Each read that shows a session carries the result as an optional `continuation` field: the Processing job, the Agents list row and its group lots, the history read's attempts and their group lots. `recoveryFor` renders an `interrupted` failure's recovery from it; the frontend renders it with the contracts' `continuationAdvice` and never works it out.

| Field | Meaning | Values |
| --- | --- | --- |
| `action` | What continues the session from this job's view | `message`, `queued`, `running`, `fresh`, `replaced`, `history`, `none` |
| `needs` | Steps the operator takes first, in order | `resume_agents`, `unarchive`, `sign_in` |
| `stopped` | What stopped a session only a fresh one continues | `cancelled`, `failed`, `resume_unavailable`, `waiting_for_login`, `crashed` |
| `fresh_refusal` | Why Start fresh is refused now, other than an archived batch | a `StartFreshRefusal` |
| `lot` | A group lot the session doesn't read (Match holds it, or it has left), on every action but `replaced` and `history`: its standing; for a departed lot, how it left (`departure`, from its retained membership; read level 3's); and, for `message`, `queued` or `none`, a lot whose send the inbox takes instead, or null | `held` or `departed`; `released`, `finished`, `cancelled` or `failed`; `{ job_id, lot_id }` or null |
| `waits_for` | Gates past the operator's steps that park the work: a message is queued but no turn reads it, or a queued turn's claim waits | `match`, `identity`, `inventory` |

The gates `readContinuations` calls, past pause and archive (which are `needs`):

| Gate | Predicate | File |
| --- | --- | --- |
| The inbox takes a lot's send naming the session | `inboxRefusal` (`readsLot`, then archive), with the batch read as unarchived | `agents/tools/inbox.ts` |
| A group lot's items wake a turn | `deliveryLineages` (`memberRunnable`), named by `memberBlock` | `agents/session/lot-delivery.ts`, `group-turn.ts` |
| The idle session wakes with no new message | `resumeOwed` (`pendingSessionInbox` or `groupNeedsWake`, and `turnOwed`) | `agents/session/lot-delivery.ts`, used by `queueSessionResume` |
| A queued resume's claim puts the session back without a turn | `resumeWithdrawn` | `agents/session/lot-delivery.ts`, used by `runSessionTurn` |
| The queued scan takes the attempt | `attemptNotHeld` | `processing/match/held.ts`, used by `session-execution.ts` |
| A one-lot claim runs | `claimGate` with a pin check that only looks (`lookAtPin`) | `agents/session/claim-gate.ts`, used by `session-runner.ts` |
| A group claim runs | `memberClaim` for each lot, as `claimGroupLots` | `agents/session/group-turn.ts` |

Of those, `inboxRefusal`, `memberBlock`, `memberClaim`, `claimGate`, `resumeOwed` and `resumeWithdrawn` were inline in the inbox, `memberRunnable`, `claimGroupLots`, the runner's claim and `queueSessionResume`; they were extracted unchanged, and the runner calls them as before.

The rule, in the order `decideContinuation` applies it:

| Facts | Action |
| --- | --- |
| No session state | `none` |
| The viewing job holds a newer attempt | `replaced` |
| The job is back in the queue, or the attempt is `superseded` | `history` |
| Attempt committed `cancelled` and the session not running or cancelling | `fresh`, stopped `cancelled` |
| `interrupted` and crash-limited (below) | `fresh`, stopped `crashed`, with any Start fresh refusal and `lot_group` when other lots are still active |
| A claim would settle the session without a turn (a retired lot, a first turn whose identity broke, a group none remains in) | `history` |
| `waiting_input`, `finished`, `interrupted`, and the sweep wakes it with no message | `queued`, as below |
| `waiting_input`, `finished`, `interrupted` | `message`, waiting for the sending lot's gate; through a peer lot whose send the inbox takes (one with no gate first), or `none` with `match` when no lot's is taken |
| `queued`, `waiting_for_capacity`, and the claim would run but finds nothing left to resume | as the idle session the claim leaves: `message` |
| `queued`, `waiting_for_capacity` | `queued`, waiting for the queued scan's and the claim's gates; naming the viewing lot's standing when the inbox refuses its sends |
| `running`, `cancelling` | `running` |
| `failed`, `resume_unavailable`, `cancelled`, `waiting_for_login` | `fresh`, with what stopped it and any Start fresh refusal |

The viewing lot's standing in a group is decided once, apart from this rule (`viewerStanding` in `continuation.ts`): `departed` when its membership isn't active, with that membership as `departure`, `held` when Match holds it, and none when the session reads it, the same lots `readsLot` refuses. Every row after `history` carries it as `lot`, so a lot's pill reads the same in the Processing read, the Agents list and the history whatever the session's outcome, and a departed lot is named by how it left, not by its job's state now (which a later session can change, and which the Processing read gives as superseded in an archived batch). Level 1 and 2 reads leave `departure` out. A `message`, `queued` or `none` row adds the peer to send through as `via`; a `running` or `fresh` row has none. The frontend draws every lot pill, and whether a lone lot shows, from this standing through one rule (`groupLotStatus`). Its one fallback (`retainedOutcome`) is for a lot kept as history (`replaced` or `history`) and for a read from an older server: the retained membership and hold where the read carries them, else the job's state, as those builds showed.

`needs` puts `resume_agents` before `message` or `queued` in a paused batch, `unarchive` before `message`, `queued` or `fresh` in an archived one, and `sign_in` before a signed-out session's `fresh`. Start fresh's eligibility is read as if the batch were not archived, so an archived batch doesn't mask a second refusal such as `match_waiting`.

This is not stored state: the field is derived on each read and never written. Nothing sets or clears it, so it has no lifecycle row.

Older tabs validate every response against schemas that refuse unknown fields, so the field is negotiated, not merely optional. Every request from a current build sends `x-intake-read-level` (`READ_LEVEL`, `contracts/src/client-level.ts`; 1 when continuations were added, 2 for Match work and parked jobs, 3 since `crashed`, below). `forReadLevel` (`intake-server/src/api/read-level.ts`) takes each field out of a response for a request below the level that added it (`FIELD_LEVEL`): every `continuation` below level 1 or without the header, the Match fields below 2, and a continuation's `lot_group` and its lot's `departure` below 3; and it gives a request below level 3 `failed` where a continuation is stopped `crashed`, and, on that object, `resume_unavailable` for a `session_state` and `failed` for a `state` that are `interrupted`, since an older build counts an interrupted session as failed only by those (its Agents table reads an ended attempt by its own state). The header read's work items carry no continuation: the header marks a crash-limited item when it builds it (from `crashedStop`), and `forHeaderReadLevel` sends that item's `interrupted` state, and its steps', as `failed` to a build below level 2, which has no `resume_unavailable` flag and reads the item by its own state. A build from before read levels gets the same rewrites with no continuation. The retained state is unchanged; only the response is projected. The rest of the response is identical, so a level-1 or level-2 tab validates it against the schemas it shipped with. The write level is unchanged, so an old tab's writes are accepted as before. A newer tab on a level-1 or level-2 server gets that server's continuation and fields, which level 3 only adds to. Only a server from before continuations sends none: there the session page and drawer give no next step and no send reason, and an unread answer says only that it hasn't been read. A step card falls back to its job state's own reason, as it does on that server today.

Rejected: a shared rule in the contracts fed by each surface's facts, as rounds 1 and 2 had. Each surface held only some facts, so each gate the rule missed came back as a new case.

### A session whose turns keep crashing stops waking ([#527](https://github.com/MitchReyno/InvenTree-Importer/issues/527))

A turn that crashes settles `interrupted`. Settlement acknowledges the items steered into a turn only when the turn `finished`, so an interrupted settlement leaves them unacknowledged; acknowledgements the session already committed through `read_inbox` during the turn stand. When unread items remain, or the group is owed other work (`resumeOwed`), the wake sweep (`wakePendingSessions`) then queues the session again on its next pass, about every 500 ms, with no new message. Nothing bounded that, so a CLI that crashes on the same input re-ran provider turns until the batch was paused.

**The bound.** A session whose last `CRASHED_TURN_LIMIT` (3) settled turns each ended `interrupted` is *crash-limited*. Only a clean settlement or a new attempt ends that run. An admission timeout the runner requeues isn't a settlement and leaves the streak as it was; a committed interruption adds one whether or not its failure diagnostic was kept, since the streak follows the committed state, not the diagnostic. One SQL predicate decides it (`crashLimitSql`, `intake-server/src/agents/session/crash-limit.ts`), and every reader uses it:

- `resumeOwed` (`lot-delivery.ts`) returns false for it, so `queueSessionResume` never queues it: not for a pending item, a new message, a mode it owes a turn in, or a group's broken pin.
- The sweep's two capped candidate scans leave it out, so crash-limited sessions can't fill their pages and crowd out sessions with work: the pending-inbox query filters on the same SQL, and the pending-groups scan counts a group only when `resumeOwed` would queue it. The uncapped owed-modes query needs no filter; `queueSessionResume` refuses what it finds.
- `readFacts` (`continuation.ts`) reads it, and `decideContinuation` gives an `interrupted` crash-limited session `fresh`, stopped `crashed`, instead of `message`.

No claim needs the check, because no path leaves a crash-limited attempt `queued`:

- A new attempt, from a start or Start fresh, is inserted `queued` with a streak of 0 (the column's default).
- The wake can't queue an idle attempt at the limit: `queueSessionResume` asks `resumeOwed`, which refuses a crash-limited session, under its locks.
- A settlement that leaves the session `queued` (a pending message, an owed mode) clears the streak in the same transaction (`recordCrashStreak`).
- The requeues that aren't settlements (an admission timeout, an unstarted turn) keep the streak but start from a claimed, running attempt, which was queued below the limit, and a running attempt's streak changes only when its turn settles or is interrupted.

A live session at the limit is therefore `interrupted`. Cancelling it leaves the streak at three on a `cancelled` session; the history read still evaluates the predicate there but ignores it, as the state table records.

**Stored in the settlement.** The streak is a column the settlement writes in its own transaction, under its locks, from the state it settles; nothing else decides it. The failure rows were the first choice, but their absence isn't evidence of recovery: an admission timeout's requeue writes none, and `retainSessionFailure` survives a refused insert by design, so a crash could look like a clean turn. The raw output record (`agent_session_raw_output`) keeps each turn's settled state, but it is written after the settlement commits and may be dropped, so it can't decide a wake either.

| Field | Meaning | Set by | Cleared by | Read by | Invariant |
| --- | --- | --- | --- | --- | --- |
| `agent_session.crash_streak` (migration `0076`) | Settled turns in a row that ended `interrupted` | `recordCrashStreak` from the state committed, in settlement and in `interruptSessionState` after a worker loss: `interrupted` adds one (`crashStreakAfter`) | The same helper: `finished`, `waiting_input` or `queued` for its next message sets 0; `cancelled` (a turn cancelled before its recovery, or after the limit) and other states leave it. A fresh attempt starts at 0. An admission-timeout requeue, an unstarted turn's requeue and a withdrawn wake never call it | Read as a value only by `recordCrashStreak`, under the session row's lock, to work out the next one. Read as the predicate `crashLimitSql`: through `crashLimited` in `resumeOwed` (a wake, and delivery's `woken` count), by the sweep's pending-inbox page, by `readFacts` for every continuation, and, through `crashedStop`, by `processingSummary`'s interrupted jobs (`processing/read.ts`) and the header's interrupted jobs in other batches (`header/processing.ts`), which count a crash-limited session as failed (`interruptedCannotResume`). Used to decide recovery only for an `interrupted` session: `resumeOwed` and the sweep act only on idle sessions, and `stateStep` uses it only for `interrupted`, so a cancelled, replaced or historical continuation reads it and ignores it | Written only in the transaction that writes the session state it follows, so a reader under the session row's lock sees both or neither. A live session with a streak at the limit is `interrupted`; a terminal one (`cancelled`, `failed`) may keep the streak it reached, which is read but decides nothing, since only a fresh attempt continues it |
| `agent_session_resume.from_state` (migration `0039`; this change alters what the wake writes) | The idle state the session was in when a wake last queued it, read under settlement's locks | `queueSessionResume`, in the transaction that queues the session, from the session re-read under those locks (not the state it planned from); a later wake overwrites it | Ordinary turn settlement deletes it. A requeue before that point (an admission timeout, an unstarted turn), a withdrawn claim and a worker-loss interruption (`interruptSessionState`) leave it, and the next wake overwrites it | The claim's withdrawn path (`resumeWithdrawn`, then `stateBeforeWake`), which sets the session back to it; with no row, `waiting_input` when questions are open, else `finished` | It records a state the session was in under the locks the last wake took, so a withdrawn claim never restores a state a settlement had already moved past. Its presence doesn't mean a wake is still queued: only the session's state says that |

**A wake decides under settlement's locks.** `queueSessionResume` reads the lineage's latest session, then takes the locks settlement takes, in its order: the batch (shared), the group's jobs, the attempt's job and the attempt, then the session row. Only then does it read the session again, check it is still the same latest attempt and still idle, and ask `resumeOwed`; it records the state it read then, not the one it planned from, as the state a withdrawn wake goes back to. A turn that settles meanwhile is either wholly before those reads or waits for the wake's commit. Without this, an older worker's sweep that had read a twice-crashed session could write `queued` after another worker queued it, ran its third turn and settled it `interrupted` again, since the state it checked had come back to the same value.

**The lock rule.** This is the one statement of the order; the code follows it and `tests/agents/session-lock-pairs.integration.test.ts` checks it. Every writer of a session's Processing rows takes, of these, the ones it needs, in this order:

1. the supervisor fence, a session-level advisory lock held from worker start, checked first;
2. the batch row: shared (`FOR SHARE`) by settlement, the claim, a wake, delivery and an inbox append; exclusive (`FOR UPDATE`) by Start fresh and Cancel, which then take the actor's lane row;
3. a lot group's jobs in id order, then the attempt's own job (`FOR UPDATE`);
4. the attempt (`FOR UPDATE`); steps 3 and 4 are `lockSessionAttempt`.

After the attempt the order branches:

- **The claim** tries the actor's slot advisory lock `agent-slots:<actor>`, then takes a free slot row with `FOR UPDATE SKIP LOCKED` and writes it (the write's foreign key share-locks the attempt it already holds), and only then updates the session row (`setSessionState(…, 'running')`). Both slot steps are only tried, never waited for: the claim holds its job and attempt by then, so a wait there would hold up every writer of those rows, chat to that lot included, behind another batch's claim. A claim that finds the slot lock held throws `SlotLockBusy`, rolls back, releasing its rows, and goes round the claim loop: it tries again every `SLOT_WAIT_MS` (500 ms) up to `SLOT_WAIT_LIMIT_MS` (30 s), as one that found no free slot does, then leaves the session `queued` for the next sweep.
- **Settlement** updates the session row, then releases the slot row its own attempt holds (`releaseSessionSlot`); it never takes the slot lock or another slot row. Held-slot recovery does the same (`releaseConfirmedSlot`).
- **Every other writer** updates the session row and takes no slot.

Nothing but a claim takes the slot lock, and the slot rows a claim locks are free ones while settlement and recovery update only their own attempt's, so neither branch waits on the other.

A wake sets `lock_timeout` to `WAKE_LOCK_TIMEOUT_MS` (1 s), well under the pool's 5 s statement timeout. The sweep runs each wake in its own transaction; a wake that loses to another writer's locks, by a deadlock (`40P01`), a serialization conflict (`40001`), its lock timeout (`55P03`) or a statement timeout (`57014`), rolled back whole and changed nothing, so it is logged (`session_wake_contended`) and its lineage left for the next sweep while the pass goes on. Any other failure ends the pass and the worker: it means the wake's own code or the database is broken, which every later lineage would meet too, and the worker's supervisor restarts it.

| Writer | Takes, in order |
| --- | --- |
| Settlement (`runSessionTurn`) | fence; batch shared; `lockSessionAttempt`; session row; its own slot row (release) |
| Claim (`runSessionTurn`) | fence; batch shared; its gates (below); `lockSessionAttempt`; slot advisory lock (tried); a free slot row (`SKIP LOCKED`) and its write; session row |
| Wake (`queueSessionResume`, the sweep only) | `lock_timeout` 1 s; batch shared; `lockSessionAttempt`; session row; `agent_session_resume` |
| Start fresh (`replaceSession`), Cancel (`cancelProcessing`) | batch exclusive; lane; job; attempt; session row. The exclusive batch lock orders them wholly before or after every writer that takes the batch |
| Held-slot recovery (`releaseConfirmedSlot`) | `lockSessionAttempt` through `interruptSessionState`; session row; its own slot row (release). No batch lock, so it never waits for one |
| Idle cancellation (`settleCancelledIdleSessions`) | `lockSessionAttempt` through `setSessionState`; session row. No batch lock and no slot: an idle session holds none |
| Start sweep (`interruptLeftRunning`) | fence; `lockSessionAttempt`; session row |
| Instruction delivery (`deliverInstructions`) | batch shared; then per session, an inbox append's steps |
| Inbox append (`appendSessionInbox`), tool calls, answers, runner envelopes | batch shared where it takes one; the lineage's job; a group's lineage row; the attempt where it takes one |

Two claim exits break the rule and predate this change. The group gate (`claimGroupLots`) can write a departing lot's job before `lockSessionAttempt`, when a lot was retired or its identity broke at the claim (#559). The cancel exit (`claimGate` returning `cancel`) supersedes the attempt before it locks its job, so a stale wake holding the job can deadlock with it (#567). The pairwise test uses one-lot sessions and doesn't reach either.

**Start fresh restarts one lot.** The replacement route moves the lot it is pressed for to a new session: a one-lot session's lot gets a fresh attempt on the same lineage, and a `/7` group's lot leaves the group and waits for the next group, which claims it. Messages sent from the lot are on its own lineage, so its next session is given them; items on the group's own lineage stay with the group. The group keeps its other lots, still crash-limited, and each reads `fresh`, stopped `crashed`, until it is started fresh too; the last lot's Start fresh supersedes the group's attempt. The operator can always finish the recovery this way, so no group-wide replacement is built. The stopped sentence says a fresh session starts with the unread messages. Only a session with other lots still active and current in it adds that the fresh session is for this lot only and each other lot needs its own Start fresh: the continuation carries `lot_group` for it. A one-lot session, a group of one lot (the claimer makes one), the last lot left in a group, and a batch's Examine lead (whose Start fresh replaces the batch's lead, with no lot selected) have no other lot to name. Each other lot needs its own Start fresh because the claimer may put lots restarted separately into one new group.

**Alternatives rejected.**

- *Derive the run from failure rows.* See above: a requeue or a refused diagnostic leaves no row, so the run would break without a clean turn.
- *Wake only for items that arrived after the failed turn,* so a message would continue the session. Deciding "after" needs a watermark per lineage, which isn't stored. Comparing creation times is unsafe: an item's `created_at` is its transaction's start, and an append and a settlement serialise on the job row in either order, so an item appended after the crash can read as older than it and never wake the session.
- *Backoff between wakes.* With the run capped at three turns, a delay only spreads the same three turns out; it adds a timer and a stored next-wake time.
- *Group-wide Start fresh.* Not needed for recovery (above), and it would change the replacement route for every group failure, not only this one.

**Contract.** `stopped` gains `crashed`, with its own sentence, and `CRASHED_TURN_LIMIT` lives in the contracts so the sentence and the server agree. An older tab validates `stopped` against a list without `crashed`, so the read level moves to 3 (main's level 2 already reads Match work and parked jobs): a level-1 or level-2 request gets `failed` in its place and no `lot_group`, which those schemas don't list (`forReadLevel`), and `failed` advises the same Start fresh; level 0, or no level, gets no continuations. A newer tab on a level-1 or level-2 server reads that server's vocabulary, which is a subset of its own; on a server from before continuations it reads none. Both directions are checked against the schemas `origin/main` shipped: `contracts/tests/contract/local/read-level-schemas.test.ts` checks today's schemas without the crash vocabulary equal the recorded ones (`contracts/tests/fixtures/`), and the intake server's PG tests validate real level-1 and level-2 responses against those recorded schemas (`beforeCrashIssues`).

**The delivery receipt reports only this request's own effects.** `deliverInstructions` returns two counts, each checked against that rule:

- `woken` counts the sessions this request inserted a new instruction item for (`appendSessionInboxItem` says, under the lineage's append lock, whether the call inserted or replayed an item another request had inserted) that the wake's own gate (`resumeOwed`) owes a turn, idle in a batch not paused, read under those append locks. A replay, sequential or concurrent, counts nothing, whatever the session did meanwhile. The count is no promise that a turn runs: the sweep wakes it later, and the session's continuation says whether it does.
- `sessions` is not an effect but a snapshot: the live sessions delivery selected as destinations when it started, before it takes any job lock, whether this request or an earlier one gave them the instruction. It isn't re-read at commit, so a session whose turn ends `failed` after the selection is still counted though it won't read the item (#585, on main, left open). The copy says only that the instruction was sent to that many sessions ("Sent to N sessions."), not that each will apply it; "No session is working on the batch yet" reads the same snapshot.

**Limits.** Turns a worker restart interrupts (`agent_worker_interrupted`) count, so three restarts in a row during one session's turns stop it; an unexplained worker loss may be the same loop, so it stays counted. Telling a planned restart apart is left for follow-up. Sessions that existed before migration `0076` start at a streak of 0.

## State, authority and failure behavior

### Wire and journal compatibility

| Mix | First report (final frame) | Lost report, recovered by probe | Command replayed to a journalled entry |
| --- | --- | --- | --- |
| New host, new guest | unchanged fields; categories from the cause | cause and provider error kept when a valid record is present | the final frame carries the recorded detail; settled as the first report |
| New host, older guest | unchanged | the answer has only `terminalOutcome`; generic failed turn, as today | outcome only; generic failed turn, as today |
| Older host, new guest | the same fields and values as today, so settled as today; it already keeps a memory cause in `resources` (`failure-model.ts:204–214`) | the older coordinator reads only `terminalOutcome` (`coordinator.ts:1220`) and ignores the rest; generic failed turn, slot freed | **changed**: the older coordinator decodes the replayed `cause` and `provider_error` (`coordinator.ts:892–906`) and settles as it would the first report: it keeps a memory cause, and requeues an admission timeout while its retries remain (above) |
| Guest image rolled back | unchanged | the journal file has today's bytes, so the older guest answers with the outcome; it never reads the detail record | the older guest replays the outcome alone, as today |
| Host rolled back | unchanged | the older host stores what it did before; failures stored by the newer host use only categories and codes the older one lists, so its reads still validate | as "Older host, new guest" |
| Tool worker and supervisor | same image, same version | not applicable | not applicable |

`Frames.read` accepts any object (`frames.ts:35–45`), and every reader takes the keys it knows, so the extra probe fields are safe for older coordinators. The detail record's digest line ties it to the exact command, as the journal and reap receipt are tied.

No authority changes: the detail record is written and read only by the paired supervisor in the session directory, as the journal is, and the codec drops anything not on the allowlists before it reaches the host's diagnostic (`failure-model.ts:217–259`). No provider text, path or exception message enters a frame, the detail record or a log event.

### Observability

One new event, `turn_end_field_dropped { hop, field, reason }`, on whichever side drops a field: the guest's standard error for the worker and journal hops, the coordinator's for the final and probe hops. No value is logged. The decoder summary line changes; its JSON line doesn't.

## Verification strategy

- **Codec (PR-C):** first, characterization tests that pin today's frames and decoded errors for every outcome against `workerFailure`, `workerOutcomeError`, `finalFrame` and the coordinator's decoding, committed before the swap and passing on today's code. They include the asymmetric cases: a cause on a tool-policy refusal, emitted by both senders, dropped by `workerOutcomeError` and kept by the coordinator; a provider error on a refusal, dropped by the supervisor and kept by the coordinator; an unavailable resume, which the worker frame carries as `{ outcome: 'resume_unavailable' }` and the final frame as `{ failure: 'resume_unavailable' }`, characterized per hop as HEAD emits them, and a cause injected into either frame dropped by both readers. Then table-driven tests of `turnEndOf` and each envelope's encoder and reader: every outcome, each provider error shape (listed, unlisted kind, not an object, absent), each cause (registered, `agent_unknown`, unregistered, equal to the outcome, absent). Each dropped field logs the event with no value. An older-version frame (no optional fields) decodes as today. The existing `shared-vm-worker-outcome`, `shared-vm-tool-client` and `shared-vm-journal` tests pass unchanged apart from imports. The `shared-vm-native-outcome` tests assert `nativeTurnOutcome`'s string return and observe its two callbacks, which this change removes, so they are migrated to assert the returned `TurnEnd` (outcome, provider error and cause), including that a pending reap still escapes; their `finalFrame` assertions stay as wire characterization. If BI-029 PR-C has landed, each of its rules is tested at the encoder or reader the table above names, through a real `Frames` pair rather than the type alone: the terminal frame is byte-for-byte unchanged on a negotiated turn, an unnegotiated turn sends no trailer, and a stalled or corrupt trailer after a valid terminal frame leaves the latched outcome unchanged. At the guest supervisor and the coordinator the trailer is held behind a barrier, and the test shows the terminal result already returned or thrown before it is released, so a receiver that waits for the trailer before classifying fails; at the coordinator a worker shutdown forced in that gap loses only the capture, and the runner classifies the known failure, not `agent_worker_interrupted`.
- **Journal (PR-D):** unit tests with a temporary directory: a failed turn writes the detail record before the outcome line, and the journal file's bytes are exactly `digest\noutcome\n`, which is what an older guest reads; a probe returns the detail; a replayed command returns it; a missing detail gives the outcome alone with no event, as for an entry an older guest wrote; an oversized, malformed, truncated, other-digest or unregistered detail gives the outcome alone with the event; a crash injected after the detail but before the outcome leaves the entry needing reconciliation. Fault injection through the file-operations parameter, for each publication step (create, write, file `fsync` after all bytes were written, rename, directory `fsync`): the journal is still completed with the outcome line, `journal_detail_unavailable` is logged with that step, no file exists at the final name, and both the probe and a replayed command return the outcome alone. After a directory `fsync` failure, the outcome follows only what is at the final name when read: with the removal failing, the probe and a replayed command both read the record, with its cause; with the name then removed, as a crash that loses it would, both return the outcome alone with no event; with the removal succeeding but its directory `fsync` failing, and the record then restored at the final name, as a crash undoing the removal would, both read it, with its cause. A leftover `.tmp-` file with a valid record is ignored by the probe; an abort fired while the detail write is pending still leaves a complete entry; a partial outcome-line append leaves the entry needing reconciliation, even with a detail record published; a full outcome-line append whose `fsync` fails propagates the error, and a probe then reads the entry as complete, which pins the known limit. A replayed command's final frame has the first report's outcome, cause and provider error, compared on those three fields only; separately, a negotiated live report sends a `{ raw_output }` trailer after its terminal frame, while a probe answer sends none, and a command replayed to a completed entry in a negotiated envelope with a live cutoff runs no turn and sends no trailer; that frame through the coordinator's final-frame decoding, unchanged since task 4's characterization and so the same as an older coordinator's, requeues a recorded admission timeout as a startup timeout while retries remain. A process-tier test extends `src/agents/shared-vm-terminal.functional.test.ts`: its inline guest peer answers the probe with a cause only (`agent_memory_exhausted`, stored with that cause in `resources`), a provider error only (stored with it in `provider_network`), both, and neither (a generic failed turn). The combined answer keeps both fields, and its stored category is compared with the one the same fields give through the final frame in the same file, not with a literal, because PR-A changes it: the test then holds whichever of PR-A and PR-D merges first. A PG test drives a recovered admission timeout from a probe answer carrying only `terminalOutcome` and `cause`, through the coordinator's probe decoding, to a requeue as a startup timeout; the existing startup-timeout fixture injects an already-built error, so it alone doesn't prove this. RED: the probe tests fail on today's code because the stored failure has no cause or provider error.
- **Turn error (PR-B):** table tests of `TurnEnding` (first record wins, later ones ignored) and `turnError`, one per row and per provider, written first against the new module and failing until it exists. Adapter tests in `session-effort.functional.test.ts` force each order deterministically with the fake CLI and a controllable inbox: the provider's failed result raised before a failing inbox read (the provider's error wins: a characterization that passes today and guards the latch); a CLI that exits cleanly without a result while an inbox read is held, with the read rejected during teardown after the body has thrown, on both adapters (`agent_result_missing`, a host session `failed`: a characterization that passes today and guards the `body` record);  a delivery failure recorded first while a success result is already buffered in the CLI's output (`agent_delivery_failed`, not success); a Claude success read, then a held inbox read rejected during the drain (success, where today's code gives `agent_delivery_failed`: the RED gate for a late inbox failure); a success frame followed by a tool-policy refusal in a later frame, with no delivery failure (`agent_tool_refused`, as today); a success frame followed by a tool-policy refusal after an inbox-read failure (`agent_tool_refused`: the late delivery failure didn't abort the drain); a success frame and a tool-policy refusal frame written in one chunk after the CLI has closed its stdin and the delivery write has been refused, so they arrive after the child has failed, with the fixture confirming the write separately from the result (PR-B pins `agent_delivery_failed`, where today's code gives `agent_input_closed`; whichever of PR-B and BI-031 PR-D merges second changes it to `agent_tool_refused`); a Codex successful completion, failed completion and terminal `error` notification, each buffered before a refused `turn/start` reply (`agent_request_refused`) and before one with no turn ID (`agent_protocol_invalid`); a Codex steer write refused before the completion is interpreted (`agent_delivery_failed`, where today's code gives `agent_input_closed`) and one refused during teardown after it (success, as today); a Claude delivery write on the default refusal path, where a refused write fails the child, a valid item whose write the test holds in the app's write buffer while `stopDelivery()` resolves first, then refused by a CLI that closed its input first (`refusedWrite` set without the loop's `catch`; `agent_delivery_failed`, not `agent_input_closed`), and the same forced order through the session runner at the process tier (`tests/agents/sessions.functional.test.ts`, Claude), which pins the retained `agent_delivery_failed`, the session `interrupted` and the item still pending, where today's code gives `agent_input_closed` and `failed`; a child failure recorded before the delivery's poll (the child's failure; a regression guard, since which handler runs first today isn't forced); a Codex inbox read held in flight while the body interprets a successful completion and tears down, with the child recording a failure during teardown and the read then rejecting while `stopDelivery()` waits for it (success, as today: the callback checks `succeeded` before the child), and the same held read on Claude after its success frame (the drain records the child's failure, where today's code gives `agent_delivery_failed`); a child failure recorded while the delivery's inbox read is already in flight, with the read then rejecting before the body has observed the child's failure (`agent_frame_capacity`, not `agent_delivery_failed`), forced deterministically with a held poll, through each adapter with the body's read of the child's failure held until the poll has failed, and as a unit test of the loop's recording against a stub child; through the fake CLI without that hold the body reads the failure first, so that version is a characterization; a Claude write refused through the real child, followed by the kernel's kill for memory (`agent_memory_exhausted`, as today); a refused write the delivery handles before the body reads the closed input, held deterministically, on both adapters (`agent_delivery_failed`, as today); a non-zero exit after the success (Claude `agent_process_failed`, Codex a successful turn, both as today); an external cancellation during a delivery failure (the runner's override still gives `agent_cancelled`); the existing memory and inbox-read adapter tests unchanged, and the `memoryKillOr` unit test moved to `turnError`'s row 8 with the same cases. After BI-031 PR-D, the four refused-write cases in the table above on the Claude adapter, and the Claude deployed-route stop-wins adapter and process assertions switch to a successful turn with the item still pending, while the stop-wins test stays on the default refusal path.
- **Categories (PR-A):** a table test in `session-failures.policy.test.ts` over every code's category and text, so any later remap is deliberate; a test that each registered cause describes a failed turn, a provider error keeps `provider_network` and `agent_unknown` gives `internal`. The existing memory test keeps its memory assertions unchanged; its final non-memory contrast, which expects a wrapped `agent_process_failed` to stay `provider_network` (`session-failures.policy.test.ts:180–184`), moves into the category table with its new expectation, `interrupted` and the new guidance. Regression guards: `agent_vm_unavailable` keeps its category and text; the busy-route requeue (`intake-server/tests/integration/pg/agents/turn-capacity`, `intake-server/tests/system/process/agents/concurrent-relay-turns`) and the admission-timeout requeue (`intake-server/tests/integration/pg/agents/startup-timeouts`, which drives the wrapped VM error through the runner) still pass; the host's unwrapped admission timeout is checked for its category and text only, in `session-failures.policy.test.ts`, not through a requeue. Coordinator tests for a synthetic route with no relay and a connection closed before sending. `pnpm contracts:check` shows no change. Frontend tests run unchanged.
- **Decoder (PR-E):** `stop-report.functional.test.ts` checks the summary for an error with a code, one with an errcode, one with neither and a non-error, and that it carries no stack. A message with newlines, a carriage return, an escape sequence and a C1 control gives one summary line with each escaped. A process test of the decoder's stop path checks the actual standard error: one JSON event line followed by exactly one summary line.
- **Runner image:** PR-B, PR-C and PR-D each rebuild the runner image and run the smoke suite's default mode on a real paired guest, with output on the PR. That shows the turn still runs end to end; the lost-report path on a real VM is covered only by the process tier's inline guest peer, and the PR says so.

## Migration, rollout and recovery

The failure table stores a validated JSON diagnostic (`failures.ts:18–31`), and the categories and codes this change uses already exist. The crash limit adds one migration, `0076` (`agent_session.crash_streak`), which grants nothing: before starting the new session worker or the `/1` native worker, refresh the coordinator role's grants the way they were provisioned (`grantProcessing(…, 'runner')`), as `tooling/deployment/README.md` says. Both workers check the grant before they recover held capacity (`requireSessionRoleGrants`) and refuse to start without it (`session_role_grants_stale`), since a release interrupts its session and writes the streak. Without that, every ordinary settlement and worker-loss interruption is refused; the early requeues (a turn refused capacity before its work started, or an admission timeout with retries left) return before `recordCrashStreak` and leave the streak untouched.

Rollout:

- **PR-A, PR-E:** host only. Failures retained afterwards use the new categories; earlier ones keep theirs.
- **PR-B:** the adapters run on the host and in the guest; rebuild the runner image (`pnpm dev` does this when its stages change). Until it is rebuilt, VM turns keep today's precedence.
- **PR-C:** behaviour-preserving; rebuild the runner image.
- **PR-D:** rebuild the runner image. Guest and coordinator can be upgraded in either order (see the compatibility table). Entries journalled before the upgrade have no detail and recover as today.

Rollback: each PR reverts alone. Detail records left behind are ignored by an older guest. Stored failures stay readable by an older build.

## Plan-wide rules

Earlier review rounds kept finding cases of the same few classes. Each class is one rule here, and every decision above follows it; a new case is fixed by applying the rule, not by a separate patch.

1. **"As today" holds in every ordering.** A claim that a result is unchanged is checked against the code in every ordering of the events involved (provider result, child failure, delivery poll or write, stop, abort). Where any ordering's result changes, the change is stated as intended, with the code and the host state it settles to, and a regression forces that ordering.
2. **A recorded fact is read when it is used.** A failure or success that decides precedence is read at the moment the latch records, after any await, never from a sample taken before it; a success already accepted is checked before any later lookup.
3. **Recovery uses only what a read finds.** A journal probe or replay keeps a cause or provider error only when a valid record is present when it reads; no promise depends on a write, rename, removal or sync the guest could not confirm.
4. **Every mixed-version claim names its hop.** Compatibility is stated separately for a first report, a probe answer, a command replay and the raw-output trailer, against the decoder an older peer actually runs.
5. **Tests compare what the spec defines and hold in either merge order.** A test asserts only the fields the requirement specifies, compares a category that another PR changes with the equivalent path rather than a literal, and forces race orderings deterministically.
6. **Every main-spec requirement a change contradicts gets a delta**, in whichever capability owns it.

## Risks and open decisions

- **A remap someone relies on.** Nothing in the app branches on a category (only `failure-model.ts` and the debug display read it), but an operator used to `provider_network` for a crash will see `interrupted`. Accepted; the guidance is the point.
- **The precedence change moves some host sessions from `interrupted` to `failed`.** Only when the child had failed on its own before the delivery failure was handled, which is the state that failure has without a delivery. One race moves the other way: a Claude write refused after stopping won goes from `failed` to `interrupted`, so the same refusal settles the same way whichever promise settles first. Both are stated in the spec delta.
- **A detail record written but never needed.** Small files in the session directory, as journals are. Accepted.
- **Known issues left open** (defects in today's code; see [known issues](../../../docs/KNOWN_ISSUES.md)): #422, a journal outcome line whose `fsync` failed can still be read as complete; #420, a CLI's refusal of an operator write discards its queued frames, which also loses a later failure it reported, until BI-031 PR-D; #423, `agent_request_refused` reads as a provider failure for local Codex requests; #424, a VM turn whose host inbox read fails settles through the journal probe rather than by precedence. Deferred limit of this plan: journal detail recovery after a dropped connection is tested only against the process tier's inline guest peer, not a real paired guest, because a qualification run that drops a real guest's connection mid-turn needs a fault hook in the deployment scripts, out of proportion to PR-D; task 6.6 adds its register entry when PR-D merges. Overlapping entries: #390 and #391, intermittent failures in `child.functional.test.ts` and `session-effort.functional.test.ts` memory-kill tests that PR-B's adapter tests extend.
- **Open decisions** (also in the [proposal](proposal.md#open-decisions-and-assumptions)): the codec before BI-029 PR-C; whether a VM crash should settle `interrupted` like a host one, as a separate item.
