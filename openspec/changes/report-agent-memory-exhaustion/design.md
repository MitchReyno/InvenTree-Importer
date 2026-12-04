# Design assessment

## Context and grounding

A VM tool turn runs the provider CLI inside a worker container with a 640 MiB memory ceiling (`tooling/deployment/bridge/tool-turn.sh`). The tool worker starts the CLI through `AgentChild`, which maps a non-zero exit to `agent_process_failed`. The worker reports the turn's outcome to the coordinator: `agent_turn_failed` with that code as its `cause`, except for the tool-policy refusals in `REFUSAL_OUTCOMES`, which travel as themselves. The coordinator's `sessionFailure` takes the category from the outer code, so every such exit is `provider_network`.

When the container's memory cgroup reaches its limit, the kernel kills the process with the highest score, normally the CLI. The CLI then ends with `SIGKILL` and no exit code, and the cgroup's `memory.events` `oom_kill` counter goes up by one.

The guest stages each delivered image as a temporary file and adds a sentence telling the agent to open the path with its image/file tool (`shared-vm/stage-evidence.ts`). That sentence is built in code for every reply, so it can change without a new profile.

## Goals and constraints

An out-of-memory kill of the CLI must be stored as `agent_memory_exhausted` in a `resources` category, with recovery guidance about memory, not provider availability. Cancellation and the app's own reap must keep their codes. Host sessions and VMs without cgroup v2 keep today's behavior. No raw output or path enters the diagnostic.

The guidance must work for every stage. Examine and Images have `inspect_region`; Research has only `match_logo`; every stage can fetch a region with `fetch_evidence`.

## Decisions and alternatives

### Compare the cgroup OOM counter at spawn and exit

`AgentChild` takes an optional `oomKills` reader. It reads the counter when it spawns the CLI. When the CLI closes by `SIGKILL`, with no failure already recorded and no stop requested by the app, it reads the counter again. A higher count is `agent_memory_exhausted`; anything else keeps `agent_process_failed`. A reader that cannot read or parse the file returns `undefined`, and an `undefined` at either end keeps the old code.

The Claude session adapter passes the reader only for guest tool sessions (`host.guestTools`). The Codex guest runs its CLI behind `flock`, so a kill of Codex reaches `AgentChild` as `flock`'s exit code, not as `SIGKILL`; Codex keeps `agent_process_failed`. The reader lives in its own module with the cgroup path as a parameter, so tests point it at a fixture file.

Rejected: treating every `SIGKILL` as memory exhaustion, because the app's own escalation uses it. Rejected: Docker's `OOMKilled`, which reports only the container's main process.

### Carry the code as its own outcome

`agent_memory_exhausted` joins the outcomes the bridge keeps as themselves. The worker frame, the turn journal and the coordinator's outcome parser already accept that list, so the coordinator builds a `NativeSessionError('agent_memory_exhausted')` and the stored category is `resources`. A coordinator from before this change would not know the outcome; both sides ship in one build.

### A `resources` category

The category's summary says the session ran out of a resource it needs and was stopped. The code's own description is more specific: the agent ran out of memory in its session container, and the recovery says what to look for in the history (scripts that load full-size photos) before running the step again. The contracts' `failureCauseText` gets a sentence for the code.

### Steer in the file-delivery text

The staged-image sentence, and the matching sentences for image-tool pictures and ask previews, add: look at the file with your image/file tool; don't load it into scripts or image libraries, because the session's memory is limited and a full-size photo decoded in a script can stop it; to zoom or crop, call `fetch_evidence` with a region, or `inspect_region` where your stage has it. The text also states the file exists only for this turn, which it already does for `fetch_evidence`.

Rejected for now: changing the sealed base instructions. That needs a new profile, and the per-image sentence reaches the agent at the moment it has the path.

## State, authority and failure behavior

No new authority or state. The counter read is a local file read in the worker container. A failure already recorded by `AgentChild` (frame or output capacity, protocol, cancellation) is never replaced. Settlement, reap and slot release are unchanged.

## Verification strategy

- `AgentChild` unit tests: a child that kills itself with `SIGKILL` while the reader's count rises fails with `agent_memory_exhausted`; the same exit with an unchanged count, or with no reader, fails with `agent_process_failed`; a plain non-zero exit with a rising count stays `agent_process_failed`.
- Failure model and worker-outcome tests: the code maps to `resources`, the worker frame carries it as the outcome and the coordinator rebuilds it.
- Staged-evidence test: the file-delivery text names the image tools and warns against scripts.
- Contracts: the failure-text table covers the new code (it is a typed `Record`).

These tests do not start the VM or a provider. A live check on the VM is recorded in the PR if run.

## Migration, rollout and recovery

No migration. Rebuild the runner image (`pnpm dev` does this when its stages change) and restart the coordinator. Rollback is the previous build; failures already stored with the new code keep it, and an older reader without the code shows it as an unknown code.

## Risks and open decisions

An unrelated process OOM-killed during the turn, followed by the CLI being killed by `SIGKILL` for another reason, would be reported as memory exhaustion. Both point at memory pressure in the same container, so the label is still useful.
