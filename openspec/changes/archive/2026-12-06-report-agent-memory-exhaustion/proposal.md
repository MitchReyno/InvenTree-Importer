# Change proposal

## Problem and intended outcome

A Claude session in a VM tool worker that runs out of memory is reported as a provider connection failure. The operator is told to check provider availability, when the real cause is the worker's 640 MiB memory ceiling. The app should name memory exhaustion as its own failure, with recovery guidance that fits it.

The same sessions ran out of memory because Claude decoded full-size photos in its own Python scripts. The file-delivery guidance should steer the agent to the app's image tools for zooming, cropping and measuring, rather than opening the delivered photo in a script or image library.

## Change identity and linked items

Change name: `report-agent-memory-exhaustion`.

Linked BI items: None. This corrects the reporting of an existing failure and the wording of existing guidance.

## Current behavior and evidence

On 2026-12-04, both attempts of Examine session `fdc88251-2d15-46bd-8c68-6ea626cb5b59` failed about 90 s into reading 20 photos. Each was recorded as `agent_turn_failed`, category `provider_network`, cause `agent_process_failed`.

The agent VM's kernel log shows a memory-cgroup OOM kill of `claude` in the turn's worker container a second before each failure (VM uptime 611 s and 970 s, against failures at 04:26:46 and 04:32:45 UTC). Both containers were at `usage 655360kB, limit 655360kB`. The second kill also took a `python3` process of about 233 MB.

Claude had written `thumb.py` and `crop.py` in the session folder and was cropping the full-size original photos with PIL, for example a 4300 × 2000 region. The delivered-file text in `shared-vm/stage-evidence.ts` tells the agent only to open the path with its image/file tool, and the shared stage instructions say to use built-in tools for scripts and file operations.

`AgentChild` (`agents/child.ts`) turns any non-zero exit into `agent_process_failed`, which `failure-model.ts` maps to `provider_network`. A signal is not distinguished, and stderr is not kept.

## Scope and non-goals

Included:

- A new failure code `agent_memory_exhausted` with a new category `resources`, whose summary and recovery describe a session that ran out of memory.
- `AgentChild` reports that code when the CLI is killed by a `SIGKILL` the app did not send and the container's cgroup `oom_kill` counter rose during the turn. Only Claude guest tool sessions read the counter.
- The guest reports the turn as failed with that code as its cause. The coordinator takes the stored failure's category and guidance from that cause, and an older coordinator stores a generic failed turn.
- The file-delivery guidance for `fetch_evidence`, image tools and ask previews says to look at the file, not to load it into scripts or image libraries, and to zoom or crop with the app's tools.

Not included: Codex guest sessions, raising the worker's memory ceiling, removing Bash or other built-in tools from guest sessions, changing the sealed stage instruction packs (which needs a new profile), and reporting out-of-memory kills of other processes in the container that the CLI survives.

## Reuse and dependency assessment

No new package. Linux cgroup v2 already exposes the counter the change needs.

| Option | Goal fit and strengths | Limitations, risks and total adoption cost | Primary evidence and date checked | Unknowns / proof of fit |
| --- | --- | --- | --- | --- |
| Read the container's `/sys/fs/cgroup/memory.events` `oom_kill` counter at spawn and at exit | Kernel-owned evidence that an OOM kill happened in this container during the turn. Readable by the unprivileged runner user. No dependency. | cgroup v2 only. A host session or a cgroup v1 VM has no such file and keeps today's code. | Ran `cat /sys/fs/cgroup/memory.events` as `node` in `bench-intake-runner:personal-dev` with `--memory=64m` on the agent VM, 2026-12-04: `oom_kill 0` is present. The kernel log of the same VM named the OOM kills. | Another process's OOM kill followed by the CLI's own `SIGKILL` would be attributed to memory. The CLI is the largest process, so the kernel normally picks it. |
| Treat any `SIGKILL` as memory exhaustion | No file read. | The app's own reap escalation and a cancelled turn also end in `SIGKILL`. | `AgentChild.reject` and `close` escalate to `SIGKILL`. | Would mislabel cancellations. |
| Have the VM supervisor inspect `docker inspect` `OOMKilled` | Docker-owned evidence. | The supervisor learns it only after the worker container stops. `OOMKilled` is set only when the container's main process is killed, and here the runner survived. | `docker inspect` of the guest containers on 2026-12-04 reported `OOMKilled false`. | Does not fit this failure. |
| New sealed profile with changed stage instructions | Changes the instruction that invites scripts. | A new profile, migration, digests and guides for one sentence. Existing sealed attempts keep the old text anyway. | `stage-policy.ts` pins each pack's digest per profile. | Left for a later profile change. |

Recommended direction: the cgroup counter, checked only when the CLI died by `SIGKILL` and the app was not stopping it, plus steering in the unsealed file-delivery text.

## Capabilities

### New capabilities

None.

### Modified capabilities

`processing-agent-sessions`: memory exhaustion is a categorized failure of its own, and file-delivered images steer the agent to the app's image tools.

## Impact and dependencies

Contracts (failure code, category and sentence), the intake server's agent child, Claude session adapter, failure model and staged-evidence text, and the agent architecture document. No migration: failure codes and categories are stored in a JSON diagnostic without a database check.

The runner image must be rebuilt for the guest to report the new cause. Either side may be upgraded first. A build from before this change refuses to read a stored failure with the new category or code, so rolling back needs those rows removed or rewritten.

## Open decisions and assumptions

None. The stage instruction packs keep their sentence about scripts until a new profile is sealed.
