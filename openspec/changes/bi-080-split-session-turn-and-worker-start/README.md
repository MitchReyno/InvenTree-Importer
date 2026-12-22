# bi-080-split-session-turn-and-worker-start

Move the session turn's claim (`runSessionTurn` in `intake-server/src/agents/session/session-runner.service.ts`) into a named step, and the session worker's first configuration block (`main` in `session-worker-main.ts`) into a pure `readSessionWorkerConfig(env)`, without changing behaviour.
Planned in full: see the [proposal](proposal.md), [design](design.md) and [tasks](tasks.md). The rest of the turn stays with [`bi-031-explicit-agent-turn-state`](../bi-031-explicit-agent-turn-state/).
