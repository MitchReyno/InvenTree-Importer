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

These lists are candidates, not a complete inventory of what each removal touches. Before removing an item, the proposal searches the main specs and every active change's spec deltas by version, profile name, stage and described behaviour, and lists each requirement or scenario that relies on the item as a REMOVED or MODIFIED delta. A requirement still in an active change's delta waits for that change to sync. The requirements named below are the ones found so far.

### Execution plans and capabilities

Waits for `bi-042-write-to-real-inventree` (BI-042) PR-E, which moves `pnpm dev` and retained targets to `/4`. BI-042 still requires the earlier versions after that: its task 6 keeps the `/2`→`/3` cutover scenarios passing, and its `apply-execution` delta keeps verification of earlier runs available read-only after the switch to `/4` ("Owned fake moves to the fourth version"). The main specs also name these versions: `apply-execution` (`owned-fake-stock/1`, `owned-fake-media/1`, effects `/1`–`/3`), `approval-preparation` and `inventory-target-protection`. This sweep therefore removes or rewrites those requirements in a spec delta of its own, after BI-042 syncs, rather than deleting code a current requirement still needs. Then remove:

- `bench-effects-plan/1`–`/3`, with their builds and capabilities in `EFFECTS_VERSIONS` (`execution/effects/effects-plan.ts`), the `fourth`, `stage` and `records` flags in `decodeEffectsPlan`, and the matching branches in `execution/apply.service.ts` and `execution/authority.service.ts`.
- `owned-fake-effects/1`–`/3`, `bench-effects/1`–`/3` and `bench-effects-capability/1`–`/3` in `execution/effects/effects-capability.ts` and `contracts/src/manual.ts`.
- The plans from before effects plans: `bench-stock-plan/1` (`execution/plan.ts`, `review/authority.service.ts`, selected by `owned-fake-stock/1`) and `bench-media-plan/1` (`execution/media-plan.ts`, `review/media/media-plan.ts`).
- The `owned-fake-media/1` attachment capability. It also sends attachments for effects plans `/1`–`/3` (`mediaConfigured` in `execution/apply.service.ts`); `/4` sends them through `/api/attachment/`, so it goes with `/1`–`/3`.
- The plan list in `review/preparation/preparation-tree.ts`, `IMPORT_REFERENCE_PLANS` in `frontend/src/components/changes/RoundOutcome.tsx`, and `dev/effects-migration.ts`, which moves `pnpm dev` from `/1` to `/3`. BI-042's `changes-commit` delta requires the import-reference check for an uncertain stock result under a plan before `/4`, which `IMPORT_REFERENCE_PLANS` serves; remove that requirement in the same spec delta.
- Test fixtures default to the old versions: most `manualFixture(` callers do not pass `fourth: true`. Move them to `/4` rather than deleting their coverage.

### Session inputs, proposals and profiles

- `bench-intake-input/6` and its `/6` and `/7` branches in Processing (`processing/session-input.ts`, `session-replacement.service.ts`, `start-fresh-eligibility.service.ts`, `session-attempts.service.ts` and others). This is the `/6` pipeline listed above. It is not yet unused: `configuredInputVersion` (`processing/stage-policy.service.ts`) still seals `/6` for host agents (`native-agent/2`), `shared-vm-agent/1` and the synthetic bridge route. A batch whose Examine lead was sealed `/6` also keeps `/6` as its version under any later configuration (`leadInputVersion` in the same file): its successors seal `/6`, except under `shared-vm-agent/4`, where `prepareSessionAttempt` refuses them as `unsupported_processing_profile` (`processing/sessions/session-attempts.service.ts`). Mitch decided on 2026-12-21 to move them all to `/7`; [`bi-077-move-agent-profiles-to-stage-inputs`](../bi-077-move-agent-profiles-to-stage-inputs/) (BI-077) does that. Once it merges and the development databases are wiped, do this first, because it shrinks the profile and proposal work. Requirements found so far that describe `/6` work: in `processing-stage-pipeline`, "Examine stage and parallel successors" (the order for `native-agent/2` work, including the Inventory stage); in `processing-agent-sessions`, the scenario "Pending instruction withdrawn" (a `/6` session still receives the instruction); and in `review-records`, the scenario "Retained earlier proposal". A search for `/6` inputs (``git grep -lE 'bench-intake-input/6|`/6`|/6 |earlier input' -- openspec/specs 'openspec/changes/*/specs/*'``) also finds the main specs `approval-preparation`, `processing-coordination` and `processing-workspace`, and deltas in `bi-034-catch-version-skew-early`, `bi-071-decide-fields-from-confidence` and `revalidate-stale-lots-in-session`.
- `bench-intake-proposal/1`, the kind `selectProposalKinds` (`processing/proposals.repository.ts`) and `currentness.service.ts` assume for a stored proposal with no `schema_version`. Every proposal now records one.
- Proposal `/2` and `/4`, `bench-intake-live/1` and `/2`, `bench-intake-answer/1`, `examine-identity/1`, `native-agent/1` and `shared-vm-agent/2` and `/3` remain only in tests and applied migrations.
- Removing `/6` is the planned fix for the known issues whose own "Reached by" goes only through it (recheck each on `/7` before closing it): [#386](https://github.com/MitchReyno/InvenTree-Importer/issues/386), [#411](https://github.com/MitchReyno/InvenTree-Importer/issues/411), [#412](https://github.com/MitchReyno/InvenTree-Importer/issues/412) and [#1043](https://github.com/MitchReyno/InvenTree-Importer/issues/1043). `bi-034-catch-version-skew-early` (BI-034) therefore no longer needs its PR-E. [#393](https://github.com/MitchReyno/InvenTree-Importer/issues/393), [#394](https://github.com/MitchReyno/InvenTree-Importer/issues/394) and [#410](https://github.com/MitchReyno/InvenTree-Importer/issues/410) also occur on `/7`, and [#506](https://github.com/MitchReyno/InvenTree-Importer/issues/506) (the plain guest accepts a synthetic `/7` manifest) changes meaning once BI-077 supports synthetic `/7` on the bridge; recheck them once `/6` is gone.

### Guest protocols

The coordinator and credential worker list each earlier guest greeting so they can report the guest as outdated: `LEGACY_STATUS_PROTOCOLS` (`bench-provider-status/1`, `/2`), `LEGACY_CATALOG_PROTOCOL` (`bench-model-catalog/1`), `LEGACY_COMMAND_PROTOCOLS` (`bench-credential-command/1`–`/3`) and `LEGACY_SERVICE_PROTOCOLS` in `agents/shared-vm/coordinator.ts`.
Replace the lists with one rule per protocol family: a greeting in a family's name (`bench-provider-status/`, `bench-model-catalog/`, `bench-credential-command/`) at another version reports that service's guest as outdated. The coordinator's admission (`refuseOutdatedPeer` in `coordinator.ts`) keeps naming the service without each old version listed. BI-034's turn-greeting manifest check is separate and unaffected.

### Versions chosen to keep earlier bytes

These forks pick an older version when a document lacks a newer field, so its digest stays as it was. Give each document one version with its fields always present:

- `manual-lot-review/1`–`/3`, `manual-part-review/1`–`/2` and `manual-selection/1`–`/3` in `review/model.ts`.
- `media-inputs/1`–`/3` in `media/inputs.service.ts`, read again in `processing/model.ts`.
- The optional fields omitted "so legacy bytes are unchanged" in `contracts/src/capture.ts` and `capture/capture.service.ts` (Part assignments, settings intent, notes, reference drafts and `retired: true`), with the rule in `capture/README.md`.
- The legacy capture context kept beside the settings intent. This is a migration, not dead code: a settings save keeps both current, inserting the intent when it changed and retaining the derived legacy context when that differs (`settings-intent.service.ts` calls `captureIntentFromLegacy` and `nextLegacyContext`, which uses `legacyContextFromIntent`), because Processing inputs, Review fingerprints and lot inheritance still read the legacy context. Move those readers onto the settings intent first, then remove the legacy context row and both helpers in `contracts/src/capture-intent.ts`.

Changing these digests invalidates retained reviews, approvals and inputs, so wipe the development databases when this lands.

### Media recipes

- `documentary-crop/1` and `documentary-rotated-region/1` keep their own geometry in `media-decoder/src/decode.ts` and `rotated-region.ts`, beside the `/2` view path, and the frontend still creates `/1` rotated regions (`frontend/src/media/crop-model.ts`, `MediaCropDialog.tsx`). They cannot simply move to `bench-intake-view/2`: the rotated region accepts any rotation (`rotation_millidegrees` up to 359 999 in `contracts/src/media.ts`), while a `/2` view turns by quarter turns and straightens at most 15° (`VIEW_MAX_STRAIGHTEN_MILLIDEGREES`), and the `capture-media` requirement "Media immutable derived crops" requires oblique selections (scenario "Rotated region"). Either give `/2` arbitrary rotation or change that requirement before removing the `/1` recipes from `contracts/src/media.ts`, `media-geometry.ts` and the decoder.
- Check before removing: `bench-intake-view/1` is still produced for document page figures (`agents/tools/figures.service.ts`, `media-decoder/src/view.ts`). Fold it into `/2` only if `/2` can express a page figure.

### Frontend compatibility

- "Older server" branches that treat a field as optional: `agents/model-catalog.ts` (`read_underway ?? state`), `processing/continuation.ts` and `session-history.ts`. Make the fields required in `contracts` at the same time.
- The `batches` fallback in `AgentSessions.tsx`, which only the `ProcessingProof` fixture page passes.
- Check before removing: the `legacy` server mode in `frontend/src/test/app-feature.tsx` answers as a build from before histories, so the restore-boundary and bootstrap feature tests can show an open tab surviving a rollback to such a build. Remove it only if rolling back to a build from before histories is no longer supported. `update_required` stays: it fences an open tab from a newer server.
- The old-link redirects (`legacyRedirect` in `navigation/batch-route.ts`, `legacySubject` in `Batch.tsx`) stay unless the plan removes the requirements that keep them: in `batch-navigation`, "Legacy approval and results links redirect", "Legacy review links redirect", "Legacy processing links redirect" and "Redirects keep the query string"; in `capture-batch-settings`, the legacy subject deep link in the scenario "Access editing after removing panes".
