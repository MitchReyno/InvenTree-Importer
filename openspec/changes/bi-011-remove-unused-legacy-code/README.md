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
- The pre-0065 retained-deployment readers: `execution/cutover-bind.service.ts`, `operations/retained-apply.service.ts`, `dev/retained-grants.ts`, and the pre-0065 paths in `cutover-policy.service.ts`, `review/runner/runner-config.ts` and `deployments.repository.ts`. That change's task 8 handed them over: `bi-042-write-to-real-inventree` (BI-042) task 6 still rewrites the cutover policy and migration `0065`'s indexes, so they wait until it merges.
- Wording in `processing-lot-forming` ("One Examine lead session per batch") that says a lead cannot start when no agent default is saved. Synthetic sessions need none (`examine-trigger.service.ts:133-139`); the saved-default condition applies to provider sessions only. Found in that plan's review round 3; it predates the change.
- The header's aggregate lane flag and the "lane" wording in `header-workflow-status`, now that no attempt can hold the Processing lane, with the reads of `processing_lane.attempt_id` nothing sets: `heldLaneJob` in `processing/read.service.ts`, the lane joins in `header/active-sessions.repository.ts` and `agents/session/session-list.repository.ts`, and the `UPDATE(attempt_id) ON processing_lane` grant. With them go the `processing_dependency` join in `selectDispatchableCommands` (`processing/attempts/attempt-state.repository.ts`), which no successor row reaches, and the docs that describe these reads: the Agents read in `agents/ARCHITECTURE.md`, the header's lane wording in `frontend/ARCHITECTURE.md` and "no agent sessions in this deployment" in `tooling/deployment/README.md`.

## Every superseded contract, plan and protocol version

Mitch widened this sweep on 2026-12-21 to cover every version that a newer one replaced, not only the proposal kinds above. Backward compatibility and safe cutover are not needed and the development databases can be wiped, so each family keeps only its current version.
Removing a version also removes its decoder branches, contract schemas, fake-inventory modes, fixtures and the tests that only exercise it. A new migration narrows CHECK values; applied migrations that name the old versions stay unchanged.
Keep a test that the server refuses an old version wherever a spec requires that refusal.

### Execution plans and capabilities

Waits for `bi-042-write-to-real-inventree` (BI-042) PR-E, which moves `pnpm dev` and retained targets to `/4`. Remove the rest once that merges:

- `bench-effects-plan/1`–`/3`, with their builds and capabilities in `EFFECTS_VERSIONS` (`execution/effects/effects-plan.ts`), the `fourth`, `stage` and `records` flags in `decodeEffectsPlan`, and the matching branches in `execution/apply.service.ts` and `execution/authority.service.ts`.
- `owned-fake-effects/1`–`/3`, `bench-effects/1`–`/3` and `bench-effects-capability/1`–`/3` in `execution/effects/effects-capability.ts` and `contracts/src/manual.ts`.
- The plans from before effects plans: `bench-stock-plan/1` (`execution/plan.ts`, `review/authority.service.ts`, selected by `owned-fake-stock/1`) and `bench-media-plan/1` (`execution/media-plan.ts`, `review/media/media-plan.ts`).
- The `owned-fake-media/1` attachment capability. It also sends attachments for effects plans `/1`–`/3` (`mediaConfigured` in `execution/apply.service.ts`); `/4` sends them through `/api/attachment/`, so it goes with `/1`–`/3`.
- The plan list in `review/preparation/preparation-tree.ts`, `IMPORT_REFERENCE_PLANS` in `frontend/src/components/changes/RoundOutcome.tsx`, and `dev/effects-migration.ts`, which moves `pnpm dev` from `/1` to `/3`.
- Test fixtures default to the old versions: most `manualFixture(` callers do not pass `fourth: true`. Move them to `/4` rather than deleting their coverage.

### Session inputs, proposals and profiles

- `bench-intake-input/6` and its `/6` and `/7` branches in Processing (`processing/session-input.ts`, `session-replacement.service.ts`, `start-fresh-eligibility.service.ts`, `session-attempts.service.ts` and others). This is the `/6` pipeline listed above. It is not yet unused: `configuredInputVersion` (`processing/stage-policy.service.ts`) still seals `/6` for host agents (`native-agent/2`), `shared-vm-agent/1` and the synthetic bridge route. Mitch decided on 2026-12-21 to move them all to `/7`; [`bi-077-move-agent-profiles-to-stage-inputs`](../bi-077-move-agent-profiles-to-stage-inputs/) (BI-077) does that. Once it merges, do this first, because it shrinks the profile and proposal work.
- `bench-intake-proposal/1`, the kind `selectProposalKinds` (`processing/proposals.repository.ts`) and `currentness.service.ts` assume for a stored proposal with no `schema_version`. Every proposal now records one.
- Proposal `/2` and `/4`, `bench-intake-live/1` and `/2`, `bench-intake-answer/1`, `examine-identity/1`, `native-agent/1` and `shared-vm-agent/2` and `/3` remain only in tests and applied migrations.
- Removing `/6` is the planned fix for the known issues reached only through it: [#386](https://github.com/MitchReyno/InvenTree-Importer/issues/386), [#394](https://github.com/MitchReyno/InvenTree-Importer/issues/394), [#411](https://github.com/MitchReyno/InvenTree-Importer/issues/411), [#412](https://github.com/MitchReyno/InvenTree-Importer/issues/412) and [#1043](https://github.com/MitchReyno/InvenTree-Importer/issues/1043). `bi-034-catch-version-skew-early` (BI-034) therefore no longer needs its PR-E. [#393](https://github.com/MitchReyno/InvenTree-Importer/issues/393) and [#410](https://github.com/MitchReyno/InvenTree-Importer/issues/410) also occur on `/7`, and [#506](https://github.com/MitchReyno/InvenTree-Importer/issues/506) concerns the plain VM route that BI-077 retires; recheck them once `/6` is gone.

### Guest protocols

The coordinator and credential worker list each earlier guest greeting so they can report the guest as outdated: `LEGACY_STATUS_PROTOCOLS` (`bench-provider-status/1`, `/2`), `LEGACY_CATALOG_PROTOCOL` (`bench-model-catalog/1`), `LEGACY_COMMAND_PROTOCOLS` (`bench-credential-command/1`–`/3`) and `LEGACY_SERVICE_PROTOCOLS` in `agents/shared-vm/coordinator.ts`.
Replace the lists with one rule: a greeting that is not the current protocol reports an outdated guest. This keeps the skew report, which BI-034 relies on, without naming each old version.

### Versions chosen to keep earlier bytes

These forks pick an older version when a document lacks a newer field, so its digest stays as it was. Give each document one version with its fields always present:

- `manual-lot-review/1`–`/3`, `manual-part-review/1`–`/2` and `manual-selection/1`–`/3` in `review/model.ts`.
- `media-inputs/1`–`/3` in `media/inputs.service.ts`, read again in `processing/model.ts`.
- The optional fields omitted "so legacy bytes are unchanged" in `contracts/src/capture.ts` and `capture/capture.service.ts` (Part assignments, settings intent, notes, reference drafts and `retired: true`), with the rule in `capture/README.md`.
- `captureIntentFromLegacy` and `legacyContextFromIntent` in `contracts/src/capture-intent.ts`.

Changing these digests invalidates retained reviews, approvals and inputs, so wipe the development databases when this lands.

### Media recipes

- `documentary-crop/1` and `documentary-rotated-region/1` keep their own geometry in `media-decoder/src/decode.ts` and `rotated-region.ts`, beside the `/2` view path. The frontend still creates `/1` rotated regions (`frontend/src/media/crop-model.ts`, `MediaCropDialog.tsx`). Move manual crops to `bench-intake-view/2`, then remove the `/1` recipes from `contracts/src/media.ts`, `media-geometry.ts` and the decoder.
- Check before removing: `bench-intake-view/1` is still produced for document page figures (`agents/tools/figures.service.ts`, `media-decoder/src/view.ts`). Fold it into `/2` only if `/2` can express a page figure.

### Frontend compatibility

- "Older server" branches that treat a field as optional: `agents/model-catalog.ts` (`read_underway ?? state`), `processing/continuation.ts` and `session-history.ts`. Make the fields required in `contracts` at the same time.
- The `legacy` fallback keys (`failure?.id ?? 'legacy'`), the fallback in `AgentSessions.tsx` and `legacyStatus` in `ReviewQueue.tsx`.
- The `legacy` server mode in `frontend/src/test/app-feature.tsx`, which answers as a build from before histories. `update_required` stays: it fences an open tab from a newer server.
- The old-link redirects (`legacyRedirect` in `navigation/batch-route.ts`, `legacySubject` in `Batch.tsx`) stay unless the plan removes the batch-navigation requirement "Legacy approval and results links redirect".
