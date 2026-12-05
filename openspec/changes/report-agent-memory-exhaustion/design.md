# Design assessment

## Context and grounding

A VM tool turn runs the provider CLI inside a worker container with a 640 MiB memory ceiling (`tooling/deployment/bridge/tool-turn.sh`). The tool worker starts the CLI through `AgentChild`, which maps a non-zero exit to `agent_process_failed`. The worker reports the turn's outcome to the coordinator: `agent_turn_failed` with that code as its `cause`, except for the tool-policy refusals in `REFUSAL_OUTCOMES`, which travel as themselves. The coordinator keeps a cause only when it is a registered code. The coordinator's `sessionFailure` takes the category from the outer code, so every such exit is `provider_network`.

When the container's memory cgroup reaches its limit, the kernel kills the process with the highest score, normally the CLI. The CLI then ends with `SIGKILL` and no exit code, and the cgroup's `memory.events` `oom_kill` counter goes up by one.

The guest stages each delivered image as a temporary file and adds a sentence telling the agent to open the path with its image/file tool (`shared-vm/stage-evidence.ts`). That sentence is built in code for every reply, so it can change without a new profile.

## Goals and constraints

An out-of-memory kill of the CLI must be stored as `agent_memory_exhausted` in a `resources` category, with recovery guidance about memory, not provider availability. Cancellation and the app's own reap must keep their codes. Host sessions and VMs without cgroup v2 keep today's behavior. No raw output or path enters the diagnostic.

The guidance must work for every stage. Examine and Images have `inspect_region`; Research has only `match_logo`; every stage can fetch a region with `fetch_evidence`.

## Decisions and alternatives

### Compare the cgroup OOM counter at spawn and exit

`AgentChild` takes an optional `oomKills` reader. It reads the counter when it spawns the CLI. When the CLI itself exits (its `exit` event, before a descendant holding its output open is reaped) by a `SIGKILL` the app did not send, it reads the counter again, and a higher count marks the exit as killed for memory. The app marks its own `SIGKILL` escalation before sending it. Output can still arrive just after `exit`, so after a marked exit a read waits for the output to close, or for 200 ms at most (`MEMORY_EXIT_DRAIN_MS`). It reads the frames that arrive, and only then fails. Output after that time, by the clock rather than the timer, is discarded, so it can't replace the result, and a descendant holding the output open can't stall the turn until its deadline. A send refused because the turn already failed reports that failure, not `agent_input_closed`, so it can't be promoted to a memory kill. Once the CLI has exited, the delivery loop starts no further poll, and an item from a poll already under way isn't written and stays pending while the read drains.

Limitation: an operator write already in flight when the kernel kills the CLI aborts the turn through the delivery failure. The abort stops reading output, so a final frame still draining at that moment is lost, and the turn is reported as the memory kill. Avoiding that would need the delivery abort and input-failure handling reworked, which is outside this change. The adapter's teardown still reaps the group. A reader that cannot read or parse the file returns `undefined`, and an `undefined` at either end means not killed for memory.

That mark is kept apart from the failure already recorded. Every earlier failure keeps its code, except `agent_input_closed`: a write fails with a broken pipe when the CLI has just died, so a memory exit replaces it. The Claude adapter keeps one teardown, in order: stop delivery, then close the child. Only after that does it check the mark. It replaces only failures a dying CLI causes in the app's own writes: `agent_input_closed`, and `agent_delivery_failed` when the delivery failed writing to the CLI rather than polling the inbox. A login failure, a frame-capacity failure or a refusal recorded earlier keeps its code. Cancellation stops the CLI with `SIGTERM` and, if needed, the app's own `SIGKILL`, so it is never marked.

The count belongs to the container, not to the CLI, so the mark is strong evidence, not proof, that the kernel chose the CLI. The count also rises when VM-wide memory pressure kills a process in the container, so the text the operator sees says the session ran out of memory, and the recovery names both the session's limit and the VM's.

Only the Claude session adapter uses the reader. The guest's native turn puts it on the host (`containerOomKills`) for tool workers, so a host session has none and tests can give their own. This is a scope decision: the incident was Claude, and the Codex adapter's failure handling is separate and untested for this. The reader lives in its own module with the cgroup path as a parameter, so tests point it at a fixture file.

Rejected: treating every `SIGKILL` as memory exhaustion, because the app's own escalation uses it. Rejected: Docker's `OOMKilled`, which reports only the container's main process.

### Carry the code as the failed turn's cause

The guest reports the turn as it reports any other failure: outcome `agent_turn_failed`, with `agent_memory_exhausted` as its `cause`. The coordinator keeps a cause only when it is a registered code (`retainedCause`). The failure model then lets this cause describe the failed turn: the stored code stays `agent_turn_failed`, and the category, summary and recovery come from the cause.

This keeps mixed versions safe. A coordinator from before this change drops the unknown cause and stores a generic failed turn, so its turn still settles and frees its slot. Rejected: a new bridge outcome alongside the tool-policy refusals, which an older coordinator does not recognize as settled and can treat as an unconfirmed reap that keeps the slot.

A turn whose outcome is recovered later by the journal probe, after a lost connection, carries no cause, so it is stored as a generic failed turn.

### A `resources` category

The category's summary says the session ran out of a resource it needs and was stopped. The code's own description is more specific: the agent was stopped because its session ran out of memory. The recovery names both the session's and the VM's memory limits, says that loading full-size photos into scripts can exceed them, and suggests a step instruction asking the agent to use the app's image tools, or checking the VM's memory and Sessions at once, if it happens again. The contracts' `failureCauseText` gets a sentence for the code.

### Steer in the file-delivery text

The staged-image sentence, and the matching sentences for image-tool pictures and ask previews, add: look at the file with your image/file tool; don't load it into scripts or image libraries, because the session's memory is limited and a full-size photo decoded in a script can stop it; to zoom or crop, call `fetch_evidence` with a region, or `inspect_region` where your stage has it. The text also states the file exists only for this turn, which it already does for `fetch_evidence`.

Rejected for now: changing the sealed base instructions. That needs a new profile, and the per-image sentence reaches the agent at the moment it has the path.

## State, authority and failure behavior

No new authority or state. The counter read is a local file read in the worker container. A failure already recorded by `AgentChild` (frame or output capacity, protocol, cancellation) is never replaced. Settlement, reap and slot release are unchanged.

## Verification strategy

- `AgentChild` unit tests: a child that kills itself with `SIGKILL` while the reader's count rises fails with `agent_memory_exhausted`; the same exit with an unchanged count, or with no reader, fails with `agent_process_failed`; a plain non-zero exit with a rising count stays `agent_process_failed`. A child the app stops with its own `SIGKILL` stays `agent_process_failed`, a cancelled child stays `agent_cancelled`, a write that fails because the CLI was killed for memory reports the memory kill once the child has exited, and a CLI killed while a descendant holds its output open is still marked after the app reaps the descendant.
- Adapter tests with the fake CLI: a CLI killed for memory fails the turn with `agent_memory_exhausted`; with no count it stays `agent_process_failed`; a frame-capacity failure followed by the kill keeps `agent_frame_capacity`; an inbox poll that fails while the CLI is killed for memory keeps `agent_delivery_failed`.
- `memoryKillOr` unit test: only `agent_input_closed`, or a delivery failure from a refused write, becomes the memory kill, and only when the exit was marked. A refused operator write can't be forced through the adapter: the CLI's exit wakes the read first.
- Failure model and worker-outcome tests: a failed turn caused by memory exhaustion is `resources` with memory guidance and keeps its code; the worker frame carries the cause, and the coordinator rebuilds it.
- Staged-evidence, preview and tool-image tests: the file-delivery text names the image tools and warns against scripts.
- Contracts: the failure-text table covers the new code (it is a typed `Record`).

These tests do not start the VM or a provider. A live check on the VM is recorded in the PR if run.

## Migration, rollout and recovery

No migration. Rebuild the runner image (`pnpm dev` does this when its stages change) and restart the coordinator. The coordinator and the guest may be upgraded in either order.

Rolling back is not clean. A build from before this change does not list the `resources` category or the new cause code, so its contract validation refuses a stored failure that has them. That breaks its session list, history and details reads for any session holding such a failure. Before rolling back, stay on this build, or remove or rewrite those failure rows.

## Risks and open decisions

An unrelated process OOM-killed during the turn, followed by the CLI being killed by a `SIGKILL` the app did not send, would be reported as memory exhaustion. Both point at memory pressure in the same container, and the operator text names the container, not the CLI. Rolling back is limited; see above.
