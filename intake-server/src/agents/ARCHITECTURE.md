# Agent runtime

**Purpose** — Decide who can start, resume or settle a provider turn.

**Include** — Session authority, credential separation, cancellation, supervisor fencing and proof required to release capacity.

**Exclude** — [Processing](../processing/ARCHITECTURE.md) owns input currentness and job lineage. Use [worker setup](worker.md) before changing deployment.

For a walkthrough, see [how agent sessions work](../../../docs/agent-sessions.md).

Native agent sessions reuse Processing attempts, currentness, human questions and retained proposals. Native support is labelled `native_unverified`: deterministic protocol tests do not establish actual inference, account access or host containment.

## Defaults and session history

One settings row, with one provider row each for Claude and Codex, belongs to the configured operator, target and target context, and applies across batches.
No billable model is selected implicitly. Expected-revision writes preserve concurrent edits. Each new native attempt seals the provider, authentication mode, requested model, effort and settings revision resolved for its stage (`resolve-selection.ts`) in its immutable input.
An operator-started attempt reads the settings under a shared lock; the Examine trigger, which runs as the agent writer, reads them once without a lock and seals that same read into every attempt it queues. Match queues Research and Images when an outcome settles, also without a lock: it reads the settings once for the jobs it replaces and once for new ones.
Default changes neither rewrite nor invalidate an existing attempt.

Examine, Research and Images may each have their own instructions (`stage_instructions`, migration `0045`), up to 1,000 characters each, counted in code points on save.
A provider attempt seals its own step's text, read from the same settings as its selection (see [lot groups](stages.md#lot-groups-bench-intake-input7)), as `stage_instructions` in its input; `synthetic-session/1` reads no settings and seals none.
The text is operator guidance: it is never stored in `processing_stage_instructions` or counted in a profile's or stage pack's digest.
The brief carries it as the first entry of its `human` section (`step_guidance`). The opening's last line names it as the operator's guidance for this step and says the app's rules and the stage's instructions win where they conflict.
A later save reaches only work queued after it: no inbox item is sent for an edit, and a queued, running or resumed attempt keeps the text it was queued with.
A Research or Images lot, whose input is sealed when a group claims it, keeps its text from when it was queued (`processing_job.step_instructions`, migration `0066`), while its selection and settings revision come from the settings at claim; a group takes only lots queued with the same text, so a group session's guidance is always its lots' queue-time text.
A lot queued before that column, or with none saved, is sealed with none and groups only with lots that have none; a failed group's automatic retry keeps the text the failed input sealed.

The separate session table stores timestamps, the native session identifier, resolved model, the effort a turn passed to the CLI (`sent_effort`, migration `0042`, shown as the session history's `sent_effort`) and one bounded progress phase.
Processing owns lifecycle and cancellation. Session reads join scoped command authority and retained attempt state in one bounded query.
The `latest_on_job` field describes selected attempt identity, not evidence freshness. Opening the batch uses the owning Processing currentness/provenance checks before exposing actionable results; history grants no suggestion authority.
History is paginated by queue time and attempt ID. The browser displays lifecycle and metadata; accepted suggestions and questions remain in the owning batch view.
Raw provider streams, stderr and credentials are not published, and only the bounded, redacted [raw output record](diagnostics.md#raw-output-records) keeps any of the streams.
A failed turn's diagnostic keeps only the provider's structured error: its kind (Claude's assistant `error`, or Codex's `codexErrorInfo` kind) and Claude's result `subtype`, each checked against a fixed list in `failures/failure-model.ts`, and an HTTP status (Claude's result `api_error_status`, or the status inside Codex's `codexErrorInfo`), checked against the 100–599 range.
A refused Codex tool is named only from fixed lists too.
A VM tool worker passes either to its supervisor and the guest sends it with its failure frame; each receiver checks it again (see [a VM turn's end](diagnostics.md#a-vm-turns-end)).

## Provider boundary

The Codex adapter (`runCodexSession` in `session/session-adapters.ts`) uses the installed Codex app-server over stdio JSON-RPC.
API-key mode uses a fixed OpenAI Responses endpoint and an environment-key provider. Its separate `codex-api` home never opens the subscription login store.
Subscription mode reads the CLI's existing native account using a dedicated application Codex home. The operator signs in directly; the application never copies an authentication store.
Effective sandbox, approval policy and provider must match the requested route before a turn starts.

The Claude adapter (`runClaudeSession` in the same file) invokes the unmodified Claude Code CLI in headless stream-JSON mode.
Host subscription mode requires a first-party CLI login. Subscriptions never use bare mode. API-key turns use bare mode to avoid keychain authentication except in guest tool sessions, where it would drop tools.
Every API-key turn must confirm `ANTHROPIC_API_KEY` as the key source before any tool call.
There is no model or authentication fallback. [Session admission](session/README.md) lists each CLI's tool and configuration checks.

Children receive an allowlisted host environment, one selected provider's key when requested, and the session's tool capability.
They never inherit application database credentials, private runner channels, inventory credentials, alternate API endpoints, provider OAuth environment tokens or proxy settings.
Native host administration and provider-managed policy remain trusted deployment boundaries; they have not been qualified through live inference here.

## Supervision and recovery

The web process only registers settings/history routes and queues Processing commands. It never launches a CLI or starts inference on page load or settings save.
A separately started worker starts queued sessions from their own rows, with bounded concurrency and no inference retry.
A per-actor PostgreSQL advisory lock prevents duplicate native supervisors.

Streams have bounded frames, total output, stderr, runtime and process-group reap deadlines. Cancellation, supersession and shutdown abort the active adapter.
The child group is terminated, escalated when needed and confirmed absent before the session's slot is released. An unconfirmed reap keeps the slot held (see [held capacity](#held-capacity-at-startup)).

## Resumable sessions

Every profile follows these rules.
Check [session admission](session/README.md) before changing adapters and [tool rules](tools/README.md) for inbox and output changes. Read [stage contracts](stages.md) before changing lot groups, briefs or typed proposals. Bind each turn to its sealed selection.
The coordinator owns PostgreSQL authority. An attempt-scoped capability permits only current, validated session operations. A session cannot approve or dispatch inventory effects.

- **Lock order:** capture (when publishing), then job and attempt, then the session row, for tool calls, claims, settlement, answers and interruption. Each tool call checks its capability and the running attempt again under those locks.
- **Cancellation:** Processing owns it. The runner aborts a turn when its attempt leaves `running`, or once it can't tell (`session/turn/attempt-watch.ts`); a cancelled or superseded attempt is never revived, and the session settles `cancelled` once its child is reaped.
- **Unconfirmed reap:** when a turn's process can't be confirmed gone, its slot stays held, and the session runner (`session/session-runner.service.ts`) logs `session_reap_pending` with the attempt ID and the error, whose cause is what left the reap pending. The stored `agent_reap_pending` failure names that cause by code when it has one, such as `agent_frame_capacity` for a VM frame over its limit (see [a VM turn cut short](diagnostics.md#a-vm-turn-cut-short)).
- **State machine** (`session/session-runner.service.ts`): a guarded claim (`session/turn/turn-claim.service.ts`) moves a session from `queued` to `running` with a slot; settlement revokes the capability, frees the slot and moves it to `queued` (more inbox items), `waiting_input` (an open question) or `finished`, or to a typed failure state. A turn that sent nothing, or whose CLI didn't start in time, goes back to `queued`, and one another worker has already settled is left alone (`settlementPath` in `session/turn/turn-settlement.service.ts`).
  No turn is continued silently: after an abrupt stop, a running session still holds its slot until a check confirms its turn gone and releases it (see [held capacity](#held-capacity-at-startup)).
  That check runs when a worker starts, and again while a worker stays up for slots whose turns it is no longer driving. A released session is marked `interrupted`, unless its attempt was already cancelled.
- **Slots** (`session/slots.service.ts`): a configurable limit (1–8, default 3) from Agent settings, lowered for a worker with a VM bridge to the [VM's turn capacity](#shared-vm-session-driver).
  Claims are serialized per actor and [fenced](#fenced-writes) by the supervisor lock. A claim takes any free slot, because [the worker's pass](#starting-queued-sessions) is the only order.
  Waiting and finished sessions hold no slot. `sessionSlotsToSpare` reads, without taking the claim's lock, how many more sessions could take a slot if they were queued now: the limit from Agent settings (not lowered to the VM's turn capacity), less the held slots, less the queued sessions that could take a slot now.
  The [lot claim](../processing/ARCHITECTURE.md#lot-groups-bench-intake-input7) seals a group only while that is above zero.
  A held slot also records its turn and what that turn started outside the worker (migration `0040`): `none` from the claim, then `host` before the native driver starts a provider process, or `vm` with the exact command just before the VM driver sends it (`recordChild` on the driver context).
  Each record is committed before its effect and cleared with the slot.

### The worker's loop

`session/worker-passes.ts` runs the session worker's steps in order, with half a second between passes: queue Examine leads, merge identity work, claim lots, relay instructions, wake idle sessions with work to do and start queued ones.
A step that fails on a database timeout, lost connection or conflict is logged once as `session_worker_step_retrying` and left for the next pass, so the turns keep running. Every step must be safe to repeat after a commit whose answer was lost.
Any other failure, or brief ones that last (`db/brief-failures.ts`), stops the worker as `session_agent_failed`, unless the failure has a code of its own (`session/worker-stop.ts`). Losing the supervisor lock ends the loop before its next step.
This covers only failures that reach the loop. A step may handle its own, as its module describes.

### Starting queued sessions

A queued session is the only record that a turn is owed, so nothing is delivered or acknowledged. Each pass (`session/session-starts.service.ts`) reads up to 50 and claims them one after another, Examine leads first and then oldest first. It drives each started turn beside the loop.

- **What it reads** (`session/session-starts.repository.ts`): sessions of its actor, target and context, of a profile it runs, with a current attempt, that aren't archived, paused or held by Match. A first turn must also have been queued by this handler version. Otherwise it never starts, and its job shows `worker_version_conflict`.
- **First turns** check the retained command's version, account, attempt and exact bytes before the claim (`requireSessionCommand`).
- **No free slot** ends the pass's claims. The next pass tries again, so a freed slot is taken within about half a second.
- **A session that can't start** is set aside for a minute, in memory, so it holds nothing back. Queued again, it is tried at once. A turn put back before it ran is tried once more at once, as a note may have landed while it started. Put back twice running, as when every VM connection is busy, it waits a minute, and still counts as waiting for a slot.
- **A brief database failure** ends the pass and sets nobody aside, unless the same session fails so twice running.
- **A claim or turn that throws** is logged once as `session_start_retrying`, with its attempt and step, until a turn of that session ends normally.

### Held capacity at startup

`held-capacity.service.ts` runs in the session worker once it holds the actor's supervisor lock (`worker.service.ts`). It reads every held slot and decides each from the slot's record.
A slot is released only when its turn started nothing outside a worker (`none`) or when the paired guest answers `worker_removed` to the existing removal probe (`inspectTerminal` with `requireReap`) for the recorded command (`confirmReaped` in `shared-vm/coordinator.ts`), within 45 s per turn (`STARTUP_REAP_CHECK_MS`), which covers a tool guest started on demand for the probe.
Turns are asked about one at a time, so a restart starts one such guest at a time.
The release is one `UPDATE` clearing what `releaseSessionSlot` clears, only while the slot still holds that exact turn and record, and every read and write of the check runs on the supervisor lock's own connection, so a worker that lost the lock releases nothing.
The release's transaction also interrupts the session (`interruptSessionState`) and appends one stream event after the slot update, so a start refused for another slot leaves no released session running; the start's later `interruptRunningSessions` sweep skips any session still holding a slot.
A slot of another target or context is kept and never probed. A claim records the turn it committed, and settlement changes a session only while its turn count and slot still hold the settled turn.

Everything else is kept, and the worker refuses with `agent_reap_confirmation_required`: a slot of another target or context, a `host` record (no process group is recorded), a slot claimed before turns were recorded, and a VM turn with no bridge or no proof.
Each outcome is logged as `held_capacity_released` or `agent_reap_unconfirmed` with the attempt and a fixed reason. Nothing is stopped or killed.

The same decision runs while a session worker stays up (`recheckSettledCapacity`). It skips an attempt that was driving when the check started, and one that is driving when that slot is considered, so a turn that starts during the check is not probed and a turn that ends during it waits for the next check.
A second run of the same attempt keeps it skipped until both have finished. It releases a slot the guest then confirms and logs that release.
A slot it cannot confirm stays held, and unlike the startup check this pass does not stop the worker.

### Fenced writes

A worker's claims, records and settlements run on pooled connections, not on the supervisor lock's, so each checks the lock itself (`supervisor-fence.service.ts`, over `workers/process-lock.service.ts`, which the apply runner shares).
Taking the lock reads the lock connection's backend PID and start time into the worker's fence (`lockAgentSupervisor` in `worker.service.ts`).
The session claim transaction, `recordTurnChild`, the settlement transaction and each interruption of the start sweep (`interruptRunningSessions`) each start with `requireSupervisorFence`, which tries for a shared advisory lock on `agent-supervisor-fence:<actor>` without waiting (it is unavailable while a new supervisor's barrier is queued or held, which refuses the write) and reads the supervisor lock's holder from `pg_locks`:

- A claim, a child record or an interruption needs this worker's connection to hold the lock. The sweep's interruption also requires the session to be in the turn it read and still to hold no slot.
- A settlement needs no other worker to hold it, so a worker that lost its connection still settles turns whose child it confirmed gone until a replacement starts.

Otherwise the transaction fails with `agent_supervisor_lock_lost` (`SupervisorLockLostError`) before writing anything. A refused settlement logs `settlement_fence_refused` and is retried every 500 ms for up to 20 s (`SETTLEMENT_FENCE_RETRY_MS`), so a replacement that refused to start and let the lock go doesn't leave the slot for the next start.

Before its held-capacity check, a new supervisor takes the fence lock exclusively for a moment (`awaitFencedWrites`), which waits for every fenced transaction already past its check.
A fenced write therefore either commits before the check reads, or starts after the new holder took the lock and is refused.
The wait is bounded by 10 s (`SUPERVISOR_FENCE_WAIT_MS`, with the transaction's statement timeout raised above it), after which the worker refuses with `agent_supervisor_writes_in_flight`.
A lock connection lost during the wait refuses with `agent_supervisor_lock_lost`. The media workers hold no supervisor lock and pass no fence.
The fence is only as good as every writer taking it: an older build's worker doesn't, so builds are never mixed for one actor.

## Shared VM session driver

A paired guest runs the CLI. Sessions on the shared VM are in one trust domain. Never expose coordinator secrets or use a lost connection as evidence of exit. Read [VM admission and tool limits](worker.md#shared-vm-session-driver) before changing the bridge.

`startSessionBridge` in `shared-vm/coordinator.ts` owns pairing, turn admission, the turn lanes and running turns. `bridge/turn-peers.ts` checks each turn guest's greeting and lane, and holds what it offers. The status, catalogue and command services in `shared-vm/bridge/` each own their connections, allowance and answers when no guest can reply.
Calls go down only, from the coordinator to a service, then `peers.ts`, then `limits.ts`. Services never import each other.
`BridgePeers` adds one close listener per connection, before any other, and that listener clears the connection from every service and turn pool.

## Page saves and readiness

A credential check prepares a temporary hold. The paired guest retains the material. A revision-checked page save selects versions together with the settings. Keep API keys and subscriptions separate. Never silently fall back to another billing route.
Check [credential lifetime and cleanup](credentials.md) before changing settings, status or dispatch. The [catalogue](catalogue.md) describes available choices and cannot grant readiness.

## Retained failure diagnostics

What a turn keeps is decided in one place, `session/turn/turn-settlement.service.ts`: how its driver ended and what settlement read give one path, and `turnRetention` says for each path whether the failure diagnostic and the raw output record are kept.
The diagnostic is written in the path's own transaction. The raw output record is handed to its writer only after settlement commits.

Distinguish a confirmed failure from an unknown turn outcome. Keep secrets and raw transcripts out of ordinary logs and public failure summaries. Use [diagnostics](diagnostics.md) for retained output, access controls and terminal ordering.
