# bi-078-split-session-bridge-by-service

Split the shared-VM session bridge closure (`startSessionBridge` in `intake-server/src/agents/shared-vm/coordinator.ts`) into one unit per guest service, with each unit's state owned and passed explicitly, without changing behaviour.
Planned in full: see the [proposal](proposal.md), [design](design.md) and [tasks](tasks.md). PR-A can start now; PR-B and PR-C wait for the bridge retirement PR of `bi-077-move-agent-profiles-to-stage-inputs`; PR-B also waits for `bi-011-remove-unused-legacy-code` PR-C (lane family rule) and PR-F (plain provider route).
Open for Mitch: the plan recommends stopping after PR-A (the three guest services) and reconsidering the turn-side PRs later (design, Alternatives).
