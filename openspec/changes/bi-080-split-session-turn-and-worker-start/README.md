# bi-080-split-session-turn-and-worker-start

Split `runSessionTurn` (`intake-server/src/agents/session/session-runner.service.ts`) into named claim, send-gate, drive and settle steps, and the session worker's `main` (`session-worker-main.ts`) into ordered startup phases reading one parsed configuration, without changing behaviour.
Planned in full: see the [proposal](proposal.md), [design](design.md) and [tasks](tasks.md). It builds on [`bi-031-explicit-agent-turn-state`](../bi-031-explicit-agent-turn-state/)'s settlement module (PR-E).
