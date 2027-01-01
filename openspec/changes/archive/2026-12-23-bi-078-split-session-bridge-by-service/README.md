# bi-078-split-session-bridge-by-service

Split the shared-VM session bridge closure (`startSessionBridge` in `intake-server/src/agents/shared-vm/coordinator.ts`) so the limits, peer bookkeeping and the status, catalogue and command services are each their own unit, with state owned and passed explicitly, without changing behaviour.
Planned in full: see the [proposal](proposal.md), [design](design.md) and [tasks](tasks.md). PR-A merged as #1213, which completes this change. Mitch chose the smaller option on 2026-12-23: turn lanes and turn running stay in the closure until BI-034 PR-C2 and the bridge retirement PR of `bi-077-move-agent-profiles-to-stage-inputs` have landed.
