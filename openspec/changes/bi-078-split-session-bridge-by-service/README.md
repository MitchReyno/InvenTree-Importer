# bi-078-split-session-bridge-by-service

Split the shared-VM session bridge closure (`startSessionBridge` in `intake-server/src/agents/shared-vm/coordinator.ts`) into one unit per guest service, with each unit's state owned and passed explicitly, without changing behaviour.
Planned in full: see the [proposal](proposal.md), [design](design.md) and [tasks](tasks.md). It waits for the `/6` and old-guest removals in `bi-077-move-agent-profiles-to-stage-inputs` and `bi-011-remove-unused-legacy-code`.
