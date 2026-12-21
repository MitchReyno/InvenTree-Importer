# bi-011-remove-unused-legacy-code

Sweep the codebase for unused legacy code and remove it. Until real batches exist, drop pre-change database rows instead of keeping a path that can still read them; [AGENTS.md](../../../AGENTS.md#database-contents) states the rule. Once real batches exist, keep a compatibility path only where a migration cannot preserve records that continuing functionality needs. Placeholder only, no proposal or implementation planned yet.

## Candidates other changes left for this sweep

[`bi-069-remove-retired-processing-paths`](../archive/2026-12-19-bi-069-remove-retired-processing-paths/) (BI-069) took the three candidates that `bi-040-save-agent-settings-together` (BI-040) left here: the guest credential store's `sign_out` and `remove_replaced` completion, Claude's status `revision` with Codex `signing_in`, and the model catalogue's scope-row invalidation.

From `bi-071-decide-fields-from-confidence` (BI-071), whose session inputs ran into the validator's size limit:

- The proposal kinds no `/7` session publishes (`bench-intake-proposal/5` and `/6`, with the `SessionProposal` union) in `RetainedSessionProposal` and `ProcessingProposal`. Every contract that inlines them grows with them, and `ProcessingInputV7` had under 5% headroom before BI-071 typed its brief entries by kind. Mitch confirmed on 2026-12-21 that no live data needs the older versions.

From the search behind `bi-069-remove-retired-processing-paths`, each left out of that change:

- The effects cutover and activation between fake-inventory versions. It overlaps `bi-042-write-to-real-inventree` (BI-042).
- The `/6` pipeline, with `native-agent/2`, `shared-vm-agent/1` and the mock route through the VM bridge.
- Guards for old links, retired setting names, older browsers and outdated VM images, and the VM credential import and rollback.
- Tables and CHECK values nothing writes now that change has merged: `processing_dependency`, `research_receipt`, the drain tables of migration `0075`, and the removed `processing_profile` and `stage` values.
- Wording in `review-records` ("Steering routed to the proposing step") and `review-workspace` ("Review map") that hides a control "when agent sessions don't exist", a state that change makes unreachable.
- The pre-0065 retained-deployment readers: `execution/cutover-bind.service.ts`, `operations/retained-apply.service.ts`, `dev/retained-grants.ts`, and the pre-0065 paths in `cutover-policy.service.ts`, `review/runner-config.ts` and `deployments.repository.ts`. That change's task 8 handed them over. `bi-042-write-to-real-inventree` (BI-042) task 6 no longer rewrites the cutover policy or migration `0065`'s indexes, and it removed the dev bind from `dev/retained-grants.ts`; its `notes.md` estimates removing the whole cutover and activation machinery.
- Wording in `processing-lot-forming` ("One Examine lead session per batch") that says a lead cannot start when no agent default is saved. Synthetic sessions need none (`examine-trigger.service.ts:133-139`); the saved-default condition applies to provider sessions only. Found in that plan's review round 3; it predates the change.
- The header's aggregate lane flag and the "lane" wording in `header-workflow-status`, now that no attempt can hold the Processing lane, with the reads of `processing_lane.attempt_id` nothing sets: `heldLaneJob` in `processing/read.service.ts`, the lane joins in `header/active-sessions.repository.ts` and `agents/session/session-list.repository.ts`, and the `UPDATE(attempt_id) ON processing_lane` grant. With them go the `processing_dependency` join in `selectDispatchableCommands` (`processing/attempts/attempt-state.repository.ts`), which no successor row reaches, and the docs that describe these reads: the Agents read in `agents/ARCHITECTURE.md`, the header's lane wording in `frontend/ARCHITECTURE.md` and "no agent sessions in this deployment" in `tooling/deployment/README.md`.
