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
| `agent_login_required` | Claude auth error on the subscription route (`session-adapters.ts:264–272`); no subscription relay (`coordinator.ts:1135–1136`) | authentication | keep | |
| `agent_credentials_unavailable` | no producer in `src` today | authentication | keep | |
| `agent_process_unavailable` | spawn error (`child.ts:119`) | configuration | keep | a missing or unrunnable executable |
| `agent_vm_unavailable` | no relay for a tool route (`coordinator.ts:1133`) | provider_network, own text (#298) | keep; also produced at `coordinator.ts:885,1138` | the untyped errors there are the same condition |
| `agent_version_unqualified`, `agent_version_unavailable` | `session-admission.ts:22,160,167` | configuration | keep | |
| `agent_admission_unavailable` | `session-admission.ts:109` | configuration | keep | |
| `agent_admission_timeout` | `claude-session-admission.ts:93`; the runner requeues on it (`session-runner.ts:1470–1474`) | timeout, own text (#303) | keep | regression guard |
| `agent_home_unavailable`, `agent_home_customizations_refused` | `codex.ts:35,37` | configuration | keep | |
| `agent_input_invalid`, `agent_profile_retired`, `agent_host_customization_refused` | the runner's input checks (`session-runner.ts:840,1039,1043,1717`); the claim; no producer | configuration | keep | |
| `agent_policy_refused`, `agent_tool_refused` | admission and the adapters' tool checks | tool_policy | keep | |
| `agent_request_refused` | a Codex JSON-RPC error reply (`session-adapters.ts:480–482`) | provider_network | keep | the provider refused |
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

Separately, a VM turn reports almost every failure as `agent_turn_failed` with the specific code as its cause (`worker-outcome.ts:15–33`, `native-outcome.ts:40–44`). `sessionFailure` takes the category from the outer code unless the cause is `agent_memory_exhausted` (`failure-model.ts:204–215`), so every row above becomes `provider_network` on the VM.

### Complexity

Medium in the codec and the journal, where mixed versions and crash points matter; low in the category table, the precedence function and the decoder summary, which are small pure functions. No new process, dependency, migration, contract or category.

## Goals and constraints

The goals are the [proposal's](proposal.md#problem-and-intended-outcome) and the requirements are the [spec delta](specs/processing-agent-sessions/spec.md). Constraints:

- The final frame keeps its fields and values, and an older coordinator settles every turn as it does today.
- The journal file keeps its exact bytes, so an older guest reads every entry a newer one wrote.
- `AgentChild`'s own rules are untouched; BI-031 owns them.
- No new category or code, so an older build still validates stored failures.
- BI-029's rules stay: errors are never retyped to carry raw output, and journal-recovered turns have no raw output.
- The two earlier fixes stay: a busy route requeues with no failure, a route with no relay fails with `agent_vm_unavailable` and its own guidance, and an admission timeout requeues up to `MAX_STARTUP_RETRIES` times before failing with its own guidance.

## Decisions and alternatives

### One turn-end codec for every hop

A new module, `agents/shared-vm/turn-end.ts`, owns what a turn's end carries:

```ts
type TurnEnd =
  | { outcome: 'done' }
  | { outcome: 'resume_unavailable' }
  | { outcome: RefusalOutcome }
  | {
      outcome: 'agent_turn_failed' | 'agent_login_required'
      providerError?: ProviderErrorDto
      cause?: SessionFailureCode
    }
```

- `turnEndOf(error)` maps a thrown error to a `TurnEnd`, once. It replaces the three outcome mappings (`worker-outcome.ts:15–23`, `native-outcome.ts:31–55`) and the two callbacks `nativeTurnOutcome` uses to smuggle the provider error and cause out (`native-outcome.ts:16–18`), so `nativeTurnOutcome` returns a `TurnEnd`. `ResearchReapPendingError` still escapes, as today (`native-outcome.ts:31–33`, `tool-worker.ts:66`).
- `turnEndFields(end)` writes the optional fields with today's gating: a provider error only on `agent_turn_failed` or `agent_login_required`, a cause only when it differs from the outcome (today `worker-outcome.ts:25–32`, `guest-turn.ts:276–281`).
- `readTurnEnd(envelope, provider, hop)` reads them back with the existing normalizers, `retainedProviderError` and `retainedCause` (`failure-model.ts:130–143, 281–286`), and rebuilds the error with `turnEndError(end)`. A field that is present but can't be kept (a cause that isn't registered, a provider error that isn't an object, a field not allowed for the outcome) is dropped, and the codec logs a fixed event, `turn_end_field_dropped`, with the hop, the field name and a reason code, never the value. An unlisted provider error kind is still normalized to `unknown`, not dropped, as the spec's "Unrecognized provider error kind" requires.
- Each hop keeps its own envelope key, because changing it would break mixed versions: the worker frame `{ outcome, … }`, the final frame `{ done: true }` or `{ failure, … }`, the probe answer `{ terminalOutcome, … }` and the journal detail record (below). The codec has one encoder and one reader per envelope, all over the same field functions.

The coordinator, the guest supervisor and the tool worker call only the codec: `settledFailure` (`coordinator.ts:166–171`) and the inline decoding (`coordinator.ts:892–906, 1061–1070`) go, and `worker-outcome.ts` becomes the worker envelope or is folded into `turn-end.ts`.

**Where BI-029's field joins.** BI-029 adds `raw_output` to the worker frame and the final frame, with a check at each receiver, a size check before sending and a `raw_output_dropped` event ("One record shape, handed off at every boundary" in its design). In the codec that is one optional field of the worker and final envelopes:

- its checker runs inside `readTurnEnd`, like the other fields;
- its pre-send rule (drop the field if the record fails its schema or the serialized frame would exceed 4 MiB) runs in the worker and final encoders;
- the probe and journal envelopes don't allow it, so a raw output record on a journal-recovered turn is dropped by construction, which is BI-029's rule;
- its drop event can be `turn_end_field_dropped` with field `raw_output`, or keep BI-029's name; that is BI-029's choice and changes nothing here.

The codec carries the field and never classifies the error by it, so BI-029's rule that no error is retyped holds.

Rejected:

- **One wire envelope for all hops.** Smaller code, but every older coordinator and guest would stop understanding the frames.
- **A TypeBox schema for the fields.** Considered in the [proposal](proposal.md#reuse-and-dependency-assessment); `validate()` refuses a whole value where these fields are normalized one at a time.

Accepted: a module of mostly mapping code, in exchange for one place to add a field.

### Journal the detail beside the outcome

The guest writes a failed turn's fields to a detail record next to the journal entry, `<attemptId>-<turn>.detail`, and the probe answer carries them.

- **What.** `digest\n` followed by one JSON line of `turnEndFields(end)`, written only when the end has a field. Its size is bounded by a named constant (`MAX_JOURNAL_DETAIL_BYTES`, 4 KiB; the fields are a code and three short values).
- **When.** `journalTurn` takes `execute(): Promise<TurnEnd>`. After `execute` returns and the abort check passes (`journal.ts:68–69`), it writes the detail record with `wx` and mode `0o600`, syncs it and the directory, then appends the outcome line and syncs, as today (`journal.ts:70–71`). The journal file's bytes are unchanged.
- **Read.** `recordedEnd(path, command)` reads the journal exactly as `recordedOutcome` does today; only a complete entry is read further. For a failed outcome it then reads the detail record and keeps it only when its first line is this entry's digest, it is within the bound, and `readTurnEnd` accepts its fields for that outcome. A missing record gives the outcome alone, silently, since older entries have none. Any other problem gives the outcome alone and logs `turn_end_field_dropped` with hop `journal`.
- **Crash points.** Stopped before the detail record: the entry has only the digest and needs reconciliation, as today. Stopped after the detail but before the outcome: the same, and the detail is never read. Stopped after the outcome: the entry is complete with its detail.
- **Where it's used.** The probe answer is `{ terminalOutcome, …turnEndFields }` (`guest-turn.ts:155–156`), and the coordinator's probe branch reads it with the codec and throws `turnEndError(end)`. A re-sent command that finds its journal (`journalTurn`'s `EEXIST` path, `journal.ts:56–58`) now returns the recorded detail too, so its final frame carries it; today it carries none (`guest-turn.ts:164`).

Because the recovered error is the same as the final frame's, the runner settles it the same way: a recovered admission timeout is requeued as a startup timeout (`session-runner.ts:1470–1474` reads the cause), and a recovered memory kill is `resources`. Both are in the spec delta.

Rejected:

- **A third line in the journal file.** An older guest compares the whole file with exactly two lines (`journal.ts:31`). After a runner image rollback every entry with a cause would need reconciliation, which keeps its slot as a pending reap.
- **A versioned JSON journal.** The same rollback problem, plus reading two formats forever.
- **Recording the cause on the host when the final frame arrives.** The probe exists because that frame never arrived.
- **Journalling raw output.** BI-029 decided recovered turns have none; the detail record holds only the codec's small fields.

Accepted: a second small file per failed turn in the session directory, with the same lifetime as the journal (nothing deletes either today).

### One function decides a session turn's error

A new module, `agents/session/turn-error.ts`, exports `turnError(facts)`, a pure function both adapters call once, after their teardown (stop delivery, then close the child), in place of their inline rules. Its facts:

- `error`: what the turn's body threw;
- `delivery`: the first delivery failure, if any, with its error and whether it was a write the CLI refused;
- `deliveryAbort`: the reason the adapter's local abort carried;
- `earlyExitIsResume`: whether a resumed turn that ended before its init is an unavailable resume (Claude passes `!initialized && turn.resume`; Codex maps its resume refusal inside its body, `session-adapters.ts:522–524`, and passes `false`);
- `killedForMemory`: the child's memory mark.

Rules, in order:

| # | When | The turn's error |
| --- | --- | --- |
| 1 | a delivery failure was recorded, and the body's error is what that failure caused: `agent_cancelled` from the local abort, the abort's own reason (Codex), or `agent_input_closed` after a refused write | `agent_delivery_failed` |
| 2 | a delivery failure was recorded, but the body's error came first: any other error, including the child's earlier failure that the delivery write rethrew (`child.ts:267–271`) | the body's error, with its provider error and cause |
| 3 | no delivery failure stands, the body's error is `agent_process_failed`, and the turn was a resume that exited before its init | `SessionResumeUnavailable` (today `session-adapters.ts:322–326`) |
| 4 | the result is `agent_input_closed`, or `agent_delivery_failed` from a refused write, and the CLI was killed for memory | `agent_memory_exhausted` (today `memoryKillOr`) |
| 5 | otherwise | the result of 1 to 3 |

The Codex body checks a completion or terminal error it has already received before it honours its abort (today the abort check comes first, `session-adapters.ts:591`), so a provider's failed completion read before a delivery failure reaches rule 2 rather than being turned into the abort.

**Where this sits next to BI-031.** Three layers, each taking the one below as input and never deciding it again:

| Layer | Owner after both changes | Decides |
| --- | --- | --- |
| Child | BI-031's `AgentChild` transition function | first failure wins; a memory exit replaces only `agent_input_closed`; `send()` rethrows the failure |
| Turn | this change's `turnError` | the body's error against a delivery failure, the resume mapping, the memory promotion of a refused write |
| Settlement | BI-031's `classifyTurnEnd` and retention table | timeout, worker restart and cancellation overrides, the next state, what is retained |

The turn layer reads the child only through `killedForMemory` and the error it threw, so BI-031 PR-C can replace the child's internals without touching it. BI-031 PR-D's refused-write rule ("After teardown, an `agent_input_closed` error with a refused delivery write becomes `agent_delivery_failed`, which `memoryKillOr` promotes as today") is rows 1 and 4: PR-D records a refused write as a delivery fact without aborting, and the table already gives the same result. If PR-D merges first, this PR moves its adapter rule into the table; if this PR merges first, PR-D sets the fact.

Rejected:

- **Fix each adapter's `catch` in place.** Two copies of the same rule, which is how it went wrong.
- **Decide it in `AgentChild`.** The child doesn't know about the inbox, the delivery loop or resumes, and BI-031 keeps it to process events.
- **Decide it in the runner.** On a VM the adapter runs in the guest, and only the guest knows the delivery facts; the runner sees the error after the codec.
- **Keep the delivery error as the cause of `agent_delivery_failed`.** `failureCauseCode` reads one level (`failure-model.ts:273–278`), so on a VM the reported cause would become `agent_input_closed` and lose that a delivery failed, and an inbox read's error is untyped anyway.

Accepted: a session that failed on its own while a delivery also failed now settles as its own failure, which can mean `failed` where it was `interrupted` on a host; the spec delta says so.

### Categories: let a VM cause describe its turn, and five remaps

- **A VM cause describes its turn.** `described()` (`failure-model.ts:207–215`) uses the cause's category, summary and recovery for any `agent_turn_failed` with a cause other than itself, not only `agent_memory_exhausted`, and keeps the code. A turn with a provider error keeps `agent_turn_failed`'s category: the provider error is the more specific fact there (in practice the two don't occur together, since a provider error's cause is the outcome itself, `worker-outcome.ts:25–32`). An `agent_unknown` cause gives `internal`, which today reads as a provider connection problem. `DESCRIBING_CAUSES` goes.
- **Five remaps**, from the table above: `agent_output_capacity` and `agent_frame_capacity` to `resources`; `agent_process_failed`, `agent_input_closed` and `agent_delivery_failed` to `interrupted`. `agent_process_failed` gets its own summary and recovery naming the CLI stopping and suggesting resuming or running the step again, since the category's "wait until the process is confirmed stopped" doesn't fit a reaped CLI.
- **Typed no-connection errors.** `noConnection` (`coordinator.ts:1126–1139`) returns `agent_vm_unavailable` for a route that is neither a tool worker nor a subscription, in place of the untyped `paired_guest_unavailable`, and so does the check that the claimed connection is still open before sending (`coordinator.ts:884–886`). Both settle `failed`, as the untyped error does today.

The admission timeout and the busy-route requeue are untouched: `failureCauseCode` and `SessionCapacityUnavailable` are not changed, and the regression tests pin both.

Rejected:

- **New categories** such as `process` or `limits`. A contract change, and an older build would refuse stored failures that use them, as the memory change found (archived design, "Migration, rollout and recovery").
- **Rewriting stored failures.** A stored diagnostic is a record of what was reported; it keeps its category.
- **Moving `agent_protocol_invalid`, `agent_truncated_frame` or `agent_result_missing`.** They come from the provider's own output, which `provider_network` names ("The provider connection or protocol failed").

### The decoder summary names the cause

`stop-report.ts` gains `stopSummary(report)`, and `media-main.ts:48` prints it in place of the fixed line: `Development decoder stopped: <code, errcode or name>: <message>. Inspect retained commands.`, or `Development decoder stopped for an unknown reason. Inspect retained commands.` for a thrown non-error. It uses the same bounded fields as the JSON line before it (`stop-report.ts:29–49`) and never the stack, so it shows nothing new. The JSON line is unchanged.

Rejected: advice per known cause. The cause of the crash under load is not known; naming it comes first.

### Order against BI-029 and BI-031

| This change's PR | BI-029 (`capture-agent-raw-output`) | BI-031 (`explicit-agent-turn-state`) |
| --- | --- | --- |
| PR-A categories | Independent: BI-029 doesn't change the failure model | Independent: BI-031's settlement table retains diagnostics, it doesn't categorize them |
| PR-B turn error | Edits the same adapter functions as BI-029 PR-A (its recorder); either order, the second rebases | Should precede BI-031 PR-D, whose rule becomes a row; independent of PR-C, which keeps the child's API |
| PR-C codec | Should precede BI-029 PR-C, so `raw_output` is added to the codec once; if PR-C merges first, this PR moves its three per-hop copies into the codec | Independent: BI-031 leaves the coordinator's turn lifecycle alone |
| PR-D journal | After this change's PR-C. Keeps BI-029's rule that a recovered turn has no raw output | Both modify "Memory exhaustion is its own failure"; whichever syncs its spec second merges the two blocks |
| PR-E decoder | Independent | Independent |

Why the codec should go first: BI-029's plan adds the same field and check to three hops; with the codec it is one field. Its plan is reviewed but not started, so the cost to it is a one-line change to its task 4 scope. If BI-029 PR-C is already under way, the reverse order costs this change a move of already-written code, which the codec's field tests then cover.

**Merging the two spec blocks.** BI-031 changes the requirement text ("unless output the CLI completed before the kill names another failure first") and the scenario "A write to the dying CLI fails first"; this change changes "The final report is lost". The edits don't overlap, so the merged block takes BI-031's text and that scenario, and this change's version of "The final report is lost".

## State, authority and failure behavior

### Wire and journal compatibility

| Mix | Final frame | Lost report, recovered by probe |
| --- | --- | --- |
| New host, new guest | unchanged fields; categories from the cause | cause and provider error kept |
| New host, older guest | unchanged | the answer has only `terminalOutcome`; generic failed turn, as today |
| Older host, new guest | the same fields and values as today, so settled as today | the older coordinator reads only `terminalOutcome` (`coordinator.ts:1220`) and ignores the rest; generic failed turn, slot freed |
| Guest image rolled back | unchanged | the journal file has today's bytes, so the older guest answers with the outcome; it never reads the detail record |
| Host rolled back | unchanged | the older host stores what it did before; failures stored by the newer host use only categories and codes the older one lists, so its reads still validate |
| Tool worker and supervisor | same image, same version | not applicable |

`Frames.read` accepts any object (`frames.ts:35–45`), and every reader takes the keys it knows, so the extra probe fields are safe for older coordinators. The detail record's digest line ties it to the exact command, as the journal and reap receipt are tied.

No authority changes: the detail record is written and read only by the paired supervisor in the session directory, as the journal is, and the codec drops anything not on the allowlists before it reaches the host's diagnostic (`failure-model.ts:217–259`). No provider text, path or exception message enters a frame, the detail record or a log event.

### Observability

One new event, `turn_end_field_dropped { hop, field, reason }`, on whichever side drops a field: the guest's standard error for the worker and journal hops, the coordinator's for the final and probe hops. No value is logged. The decoder summary line changes; its JSON line doesn't.

## Verification strategy

- **Codec (PR-C):** first, characterization tests that pin today's frames for every outcome against `workerFailure`, `finalFrame` and the coordinator's decoding, committed before the swap and passing on today's code. Then table-driven tests of `turnEndOf`, the encoders and `readTurnEnd`: every outcome, each provider error shape (listed, unlisted kind, not an object, absent), each cause (registered, `agent_unknown`, unregistered, equal to the outcome, absent), at every envelope. Each dropped field logs the event with no value. An older-version frame (no optional fields) decodes as today. The existing `shared-vm-worker-outcome`, `shared-vm-native-outcome`, `shared-vm-tool-client` and `shared-vm-journal` tests pass unchanged apart from imports.
- **Journal (PR-D):** unit tests with a temporary directory: a failed turn writes the detail record before the outcome line, and the journal file's bytes are exactly `digest\noutcome\n`, which is what an older guest reads; a probe returns the detail; a replayed command returns it; a missing, oversized, malformed, other-digest or unregistered detail gives the outcome alone, with the event except when missing; a crash injected after the detail but before the outcome leaves the entry needing reconciliation. A process-tier test extends `tests/process/shared-vm-terminal.test.ts`: a fake guest answers the probe with a cause and with none, and the stored failure has the cause and its category, or is generic. A PG test settles a recovered admission timeout as a startup timeout. RED: the probe test fails on today's code because the stored failure has no cause.
- **Turn error (PR-B):** table tests of `turnError`, one per row and per provider, written first against the new module and failing until it exists. Adapter tests in `session-effort.test.ts` check the wiring with deterministic orderings: a delivery failing while the CLI works, no delivery failure, and the existing memory and inbox-read tests unchanged; a Codex test where the failed completion arrives before the delivery failure. The interleaving of a Claude result read just before a delivery abort can't be forced through the fake CLI (the archived memory notes record the same limit), so the table is its proof.
- **Categories (PR-A):** a table test in `session-failures.test.ts` over every code's category and text, so any later remap is deliberate; a test that each registered cause describes a failed turn, a provider error keeps `provider_network` and `agent_unknown` gives `internal`; the existing memory test unchanged. Regression guards: `agent_vm_unavailable` keeps its category and text; the busy-route requeue (`pg/turn-capacity`, `process/concurrent-relay-turns`) and the admission-timeout requeue on both routes (`pg/startup-timeouts`) still pass. Coordinator tests for a synthetic route with no relay and a connection closed before sending. `pnpm contracts:check` shows no change. Frontend tests run unchanged.
- **Decoder (PR-E):** `decoder-stop-report.test.ts` checks the summary for an error with a code, one with an errcode, one with neither and a non-error, and that it carries no stack.
- **Runner image:** PR-B, PR-C and PR-D each rebuild the runner image and run the smoke suite's default mode on a real paired guest, with output on the PR. That shows the turn still runs end to end; the lost-report path on a real VM is covered only by the process tier's fake guest, and the PR says so.

## Migration, rollout and recovery

No database migration. The failure table stores a validated JSON diagnostic (`failures.ts:18–31`), and the categories and codes this change uses already exist. For the record, trunk's last migration is `0066_queued_step_instructions.sql`; BI-029's plan names `0065_agent_session_raw_output.sql`, a number trunk has already used for `0065_effects_cutover.sql`, so BI-029 needs a new number before its PR-B; BI-031 has none.

Rollout:

- **PR-A, PR-E:** host only. Failures retained afterwards use the new categories; earlier ones keep theirs.
- **PR-B:** the adapters run on the host and in the guest; rebuild the runner image (`pnpm dev` does this when its stages change). Until it is rebuilt, VM turns keep today's precedence.
- **PR-C:** behaviour-preserving; rebuild the runner image.
- **PR-D:** rebuild the runner image. Guest and coordinator can be upgraded in either order (see the compatibility table). Entries journalled before the upgrade have no detail and recover as today.

Rollback: each PR reverts alone. Detail records left behind are ignored by an older guest. Stored failures stay readable by an older build.

## Risks and open decisions

- **A remap someone relies on.** Nothing in the app branches on a category (only `failure-model.ts` and the debug display read it), but an operator used to `provider_network` for a crash will see `interrupted`. Accepted; the guidance is the point.
- **The precedence change moves some host sessions from `interrupted` to `failed`.** Only when the turn had failed on its own before the delivery failed, which is the state that failure has without a delivery. Stated in the spec delta.
- **A detail record written but never needed.** Small files in the session directory, as journals are. Accepted.
- **Open decisions** (also in the [proposal](proposal.md#open-decisions-and-assumptions)): the codec before BI-029 PR-C; whether a VM crash should settle `interrupted` like a host one, as a separate item.
