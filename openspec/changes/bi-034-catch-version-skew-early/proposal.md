# Change proposal

## Problem and intended outcome

Components of Bench Intake are deployed separately: the API and session worker, the agent VM's runner image, and the browser tab left open across a deploy. When they disagree, the failure shows up late, in the middle of a turn or after a write, instead of before anything starts (technical debt register, [ranked item 5](../../../docs/tech-debt.md#5-version-skew-between-components-fails-late)). Four gaps make up the item:

- **Guest manifests.** A server that seals a manifest field an older runner image does not know sends the turn anyway. The guest refuses the manifest only after the coordinator has recorded and dispatched the command, so the turn ends as an unexplained interruption and the slot waits on a reap. Each new field (`agent.effort` in #291, `stage_instructions` in #296) made older guests refuse whole turns until the image was refreshed.
- **Browser writes.** A tab sends a client level with every request, and the server refuses unsupported levels (BI-028 PR-B1, #336). Nothing makes a PR that changes a write operation bump that level.
- **Proposal currentness.** Proposals from `/6` sessions skip six of the `/7` source checks at publish.
- **Retries.** An agent write whose commit acknowledgement was lost is reported as `tool_failed`, "changed nothing", so the caller believes a write that landed did not, and a retry can duplicate it.

The outcome:

- The guest's turn greeting carries one named capability map, read through one parser, with a cumulative manifest revision. The coordinator claims only a guest that can read the turn's manifest, still starting guests on demand, and refuses the turn before it records or sends the command, with its own failure code `agent_vm_outdated`, only when a guest that greeted during the claim proved the route outdated.
- A contracts test fails when the contract of a browser write operation changes without a new client level, and CI refuses a rewrite of an earlier ledger entry.
- A write tool reports what is known about its outcome: a known rollback stays `tool_failed`, an unknown commit is `outcome_uncertain` with advice to re-read state before retrying, and a known commit whose later step failed reports the commit. This applies to every session. The synthetic lead treats an unfamiliar error as final, and one guard stops it republishing an uncertain lot proposal, so a lead with the guard does not resend an uncertain write while its checkpoint is reused. Older images and lost checkpoints can still resend until operation IDs.
- A `/6` proposal resting on a source any of the six `/7` checks would refuse is accepted and stored stale, under the Capture lock and before any publication effect, so it never reaches Review as current and changes nothing downstream.

Operation IDs with idempotent replay were part of the first plan. They moved to the follow-up for [#388](https://github.com/MitchReyno/InvenTree-Importer/issues/388) (a retried agent write applied twice); the technical debt register's [other findings](../../../docs/tech-debt.md#other-findings) keeps what the plan reviews learned about them. Later rounds tried reconciling uncertain writes in the synthetic lead (checkpointed markers, receipt reads, a guest capability, rollback fences) and found a new hole each time, so that moved to the same follow-up; this change adds no migration.

## Change identity and linked items

Change name: `bi-034-catch-version-skew-early`. Branches and commit/PR subjects use it, for example `feat(bi-034-catch-version-skew-early): refuse manifests a guest can't read before dispatch`.

Linked item: BI-034 (Catch version skew between components early), tracked in `.openspec.yaml` under Maintenance by this change. The register's item 5 links here.

Known issues: PR-E fixes [#386](https://github.com/MitchReyno/InvenTree-Importer/issues/386) (`/6` proposals kept on a moved lot set) and closes it, which [#413](https://github.com/MitchReyno/InvenTree-Importer/issues/413), now Fixed, no longer blocks. Operation IDs are [#388](https://github.com/MitchReyno/InvenTree-Importer/issues/388). This change fixes in the plan the guest dropping the host's outcome on a staging failure, and defers the lead's unreconciled uncertain writes to the #388 follow-up, which PR-D registers (see [design risks](design.md#risks-and-decisions)). [#434](https://github.com/MitchReyno/InvenTree-Importer/issues/434), found in review, is in today's code. It overlaps the synthetic lead's `/6` currentness entries [#410](https://github.com/MitchReyno/InvenTree-Importer/issues/410) and [#411](https://github.com/MitchReyno/InvenTree-Importer/issues/411): PR-E stores such proposals stale on the server, but the lead's own handling stays theirs.

## Current behavior and evidence

### Guest manifests

- The guest greets with a flat object (`shared-vm/guest-turn.ts:69-85`): `ready: 'bench-vm-turn/1'`, booleans (`reapProof`, `terminalProbe`, `builtinTools`, `evidenceFiles`, `turnPolicy`, `claudeSubscription`, `codexSubscription`, `providerStatus`, `modelCatalog`), one integer revision (`evidenceRelease`) and one report (`memoryBytes`). Status and catalogue peers greet with exactly `{ ready, provider }`, and the coordinator refuses any other key count (`coordinator.ts:339-365`).
- The coordinator reads each field ad hoc while admitting a turn connection (`coordinator.ts:244-301`). The two early refusals there, `runner_turn_policy_unsupported` and `runner_evidence_release_unsupported`, destroy the socket at admission, before any turn is matched to it.
- Nothing in the greeting says which manifests the guest accepts. The guest validates every command's manifest, probes included, against the `ProcessingInputV6` schema built into its image and then checks its profile against the route (`guest-turn.ts:99-127`). Every manifest object has `additionalProperties: false`, so an unknown field fails validation.
- That validation runs after the coordinator has committed the command with `recordChild` and sent it (`coordinator.ts:881-888`). The guest's refusal closes the connection; the coordinator's disconnect path probes the journal, finds no record and throws `ResearchReapPendingError` (`coordinator.ts:1032-1072`). The operator sees an interrupted turn, not a version problem.
- Guests start on demand: a turn waiting for a connection asks the route's relay for a guest (`coordinator.ts:643-650`, `754-799`), so a fresh greeting arrives only while some turn waits.
- Optional `/6` fields added under the same `bench-intake-input/6` identifier: `pinned_proposal_ids` (#97), `part_description_style` (#227), `web` (#229), `agent.effort` (#291) and `stage_instructions` (#296, BI-023). The guest started sending `evidenceRelease: 1` in #262, after `web` and `part_description_style`, and the coordinator refuses tool-worker guests without it. The [deployment guide](../../../tooling/deployment/README.md) says an older guest refuses manifests with an effort or step instructions "and the turn fails before the CLI starts".
- `/7` (`contracts/src/stage-input.ts`) is sealed only under a test-only switch (`config.ts:172-186`, `processing/stage-policy.ts:66-78`) and the guest does not accept it yet; BI-022 PR-G2 (`bi-022-agent-stage-inputs-outputs` task 11) changes the guest, coordinator and tool worker to accept `/7` and `shared-vm-agent/4`.

### Browser writes

- `CLIENT_LEVEL = 2` and the header `x-intake-client-level` (`contracts/src/client-level.ts`), set by the typed-client middleware on every request (`contracts/src/client-policy.ts:68`).
- The server accepts only `SUPPORTED_CLIENT_LEVELS = {CLIENT_LEVEL}` and refuses any other level with 409 `update_required` before routes run, except the inbox receipt replay and the Records lookup POST (`intake-server/src/api/client-level.ts`, `api/server.ts:136`). The frontend latches update-required (`frontend/src/lifecycle/write-gate.ts`).
- BI-028 PR-B2, PR-B4 and PR-B5 plan to bump the level to 3, 4 and 5 with no overlap window. Nothing ties a bump to a change in the write operations: `contracts/generated/openapi.json` (73 paths, 34 non-GET operations, generated by `contracts/scripts/generate.cjs`) can change without one. The generator puts path parameters on the path item and operation parameters (such as the media upload's headers) on the operation, and marks the upload's size limit as `x-intake-max-bytes` on its media entry (`generate.cjs:437-458`, `552-565`).

### Proposal currentness

- Every session's publish refuses removed sources (`agents/tools/handlers.ts` `refuseRemovedSources`). Only `/7` sessions also run `requireCurrentReliance` (`handlers.ts:1746-1822`), which refuses six things: a relied-on proposal that is not current, one published under a Match outcome its lot has moved on from, a cited observation not active at the cited revision, a lot whose observation set is not at the cited version, a replaced note, and a retired relied-on lot.
- `/5` and `/6` proposals carry the same `relies_on` sources (`contracts/src/processing.ts:453-469`), so the checks could apply. Deployed sessions all seal `/6` today. After PR-G2, new leads seal `/7`; `/6` remains for retained attempts, sessions draining at the cutover, and the paired synthetic bridge route.

### Retries

- Write tools run in one transaction each (`withSession`, `withLeadSession`). `transaction()` (`db/database.ts:81-106`) sends `COMMIT` after the work returns and rethrows any error.
- Any thrown error becomes `tool_failed`, "The tool failed unexpectedly and changed nothing. Try again later." (`agents/tools/server.ts:278-300`). That is false when `COMMIT` took effect and its acknowledgement was lost, and when a step after the commit failed, such as delivering the images of an `ask` with `preview: true`, whose render requests have already committed (`handlers.ts:3362-3370`, `3446-3449`). `fetch_evidence` alone answers `outcome_uncertain` after its work returned (`handlers.ts:628-688`).
- The synthetic lead retries `record_observation` and `propose_lot` in a later turn after `tool_failed`; any other error marks the observation unrecorded or the lot unformed and checkpoints that (`agents/session/synthetic-lead/synthetic-lead.ts:635-646`, `763-770`). That second path is final, so an uncertain observation or lot is not resent; a lot `propose` formed this turn is the exception, because the lead throws to keep the lot pending and a replacement attempt publishes it again (`unpublishable`, `synthetic-lead.ts:953-962`).

## Scope and non-goals

Included:

- A named capability map in the turn greeting, a single parser, the cumulative manifest revision, its frozen per-revision schemas and the retained-manifest corpus, the claim-time peer selection and refusal with its failure code, and the deployment guide and architecture updates.
- A contracts test and ledger that tie `CLIENT_LEVEL` to the effective write contracts, and a CI check that the ledgers only grow.
- Outcome classification in the write tools' wrappers for every session, and the synthetic lead's one publication guard, in one PR.
- Characterization tests of today's behaviour, first.
- `/6` proposal currentness: accepting and marking stale, as decided in [Decisions and assumptions](#decisions-and-assumptions), with the synthetic lead's `/6` estimate citing the identity it follows so #386's Undo case is caught.

Non-goals:

- Operation IDs, the operation ledger and idempotent replay, and any reconciliation of uncertain writes in the synthetic lead: the [#388](https://github.com/MitchReyno/InvenTree-Importer/issues/388) follow-up.
- A new turn protocol identifier. The map is additive under `bench-vm-turn/1`.
- Changing the status and catalogue greetings, which older coordinators require to have exactly two keys.
- Per-field capabilities. One cumulative revision covers the whole manifest (see the design).
- A second browser version, or an overlap window of supported client levels. BI-028 owns the level, its bumps and the update-required latch.
- Detecting a semantic change to a write that leaves its document unchanged, or a contract carried only in headers the document does not describe. The test is a tripwire for document changes; the comment on `CLIENT_LEVEL` still governs the rest.
- Retrying anything automatically. The server reports outcomes; it never replays an unknown write by itself.

Compatibility: an image built before this change sends no map, so the coordinator treats it as manifest revision 1 and does not claim it for manifests that carry any field added since #151, such as `web`, an effort or step instructions. Such turns fail with `agent_vm_outdated` until the image is refreshed. The deployment guide already tells the operator to refresh the runner image with every server update, and managed `pnpm dev` rebuilds it. A refresh takes effect without restarting the coordinator.

## Reuse and dependency assessment

All four parts extend existing code: the greeting and admission in `agents/shared-vm/`, TypeBox schemas and AJV in `contracts`, the generated OpenAPI document, `node:crypto` for digests, the CI workflow, and the existing `fetch_evidence` uncertainty pattern. No external package decides any of these contracts.

| Option and relevant version                                                                                         | Goal fit and strengths                                                                                                                                                             | Limitations, risks and total adoption cost                                                                                                                              | Primary evidence and date checked                                                                                                                                                        | Unknowns / proof of fit                                                          |
| ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Extend the existing greeting, contracts, CI and tool wrappers (recommended)                                         | Keeps `bench-vm-turn/1`, the coordinator's admission and claim, and the tool server's transaction seam; one parser, two ledgers and one small CI script; no new runtime dependency | Custom canonicalization for the two digests                                                                                                                             | `shared-vm/guest-turn.ts`, `coordinator.ts`, `contracts/src/client-level.ts`, `contracts/scripts/generate.cjs`, `db/database.ts`, `agents/tools/handlers.ts:628-688`; checked 2026-12-07 | Digest stability across TypeBox upgrades, checked by the ledger tests themselves |
| OpenAPI diff tools such as [oasdiff](https://github.com/oasdiff/oasdiff) to detect breaking write changes           | Classifies changes as breaking or not                                                                                                                                              | A Go binary in CI; "non-breaking" additive changes still change what an old tab sends or decodes, and BI-028 refuses any other level anyway, so any change needs a bump | Project README, checked 2026-12-07                                                                                                                                                       | Not adopted; no proof of fit attempted                                           |
| JSON canonicalization packages (RFC 8785, for example [`canonicalize`](https://www.npmjs.com/package/canonicalize)) | Standard key ordering for the digests                                                                                                                                              | The inputs are this repository's own TypeBox and OpenAPI JSON, with no floats or non-ASCII keys that need RFC 8785's number rules; sorting keys is a few lines          | [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785), checked 2026-12-07                                                                                                                   | Revisit if a schema gains non-integer numeric constraints                        |

Recommendation: extend the existing stack. The policies that matter, which manifests a guest reads, which level a browser must send and what a write's outcome was, are this application's own, and each must be checked against its own state.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `shared-vm-execution`: added requirements "Turn greetings carry a capability map", "The coordinator reads turn greetings through one parser", "Guests advertise a cumulative manifest revision", "A manifest schema no revision reads is refused as invalid input", "A manifest the guest can't read is refused before dispatch" and "Probes keep reaching guests that can answer them"; modified "Relays start guests only on demand".
- `processing-agent-sessions`: added requirements "An outdated agent VM is its own failure", "Write tools report what is known about their outcome", "Outcome reports reach the agent through the host response", "The synthetic lead does not resend an uncertain write" and "A `/6` proposal with a superseded source is stored stale"; modified "A turn without a free VM connection goes back to the queue".

The browser-write test changes no runtime behaviour, so it has no delta; BI-028's `live-updates` delta owns the client-level requirement.

## Impact and dependencies

- **Contracts:** a guest manifest revision module, its ledger and retained-manifest corpus; the client-level ledger test; the new failure code and its text; the tool result fields for a known commit; regenerated `openapi.json` and `api.d.ts`.
- **Intake server:** `agents/shared-vm/` (greeting, parser, coordinator claim, guest acceptance extracted into a testable function), `agents/failure-model.ts`, `agents/tools/handlers.ts` and `server.ts`, `agents/session/synthetic-lead/synthetic-lead.ts`, `tests/fixtures/commit-ack-proxy.ts`, `agents/ARCHITECTURE.md`. No migration.
- **CI:** a step in the existing contracts job that compares the client-level ledger, the frozen manifest schemas and the manifest corpus with the PR's base.
- **Frontend:** the new failure code's text through the shared contracts; no new UI.
- **Deployment:** the runner image must be refreshed with the server (already required); the deployment guide's per-field paragraphs are replaced by the revision rule.
- **BI-029** (`bi-029-capture-agent-raw-output`, #329): `raw_output` goes in the map under the same name, meaning "absent sends the legacy packet". Whichever lands second adapts, as the design describes.
- **BI-028** (`bi-028-push-agent-activity-live`): the client-level test should land before or with PR-B2, the first real bump. It keeps `CLIENT_LEVEL` and the header names.
- **BI-022** (`bi-022-agent-stage-inputs-outputs`) PR-G2: accepting `/7` and `shared-vm-agent/4` in the guest is the first bump after this change (manifest revision 3). PR-G2 is not scheduled and is gated on the user.
- **BI-032** (`bi-032-name-agent-failure-causes`, #339) adds a table test over every failure code's category and text; `agent_vm_outdated` joins it, whichever lands second. Both changes also modify "A turn without a free VM connection goes back to the queue": `pnpm openspec:overlap` reports a sync conflict when BI-032's change is present (checked against `origin/docs/bi-032-name-agent-failure-causes` at 25714b57). Whichever change syncs second must rewrite its MODIFIED block on top of the other's text.
- **BI-031** (`bi-031-explicit-agent-turn-state`, #337) restructures `coordinator.ts` and the synthetic lead; the claim and the lead's publication guard rebase onto whichever lands first.

## Decisions and assumptions

Decisions made by the user:

1. **`/6` proposal currentness: accept and mark stale.** BI-022 PR-G2 is not scheduled, so `/6` remains the deployed version for some time; refusing would reach agents whose sealed `/6` instructions don't explain the refusal.
2. **Write responses are in the client-level digest.** An old tab that cannot decode a committed write's response reports a failure for a write that landed. The cost is a forced reload for additive response fields too.

Assumptions:

- A guest that sends no map accepts at least `/6` as of 21e8eb19 (#151), the first paired guest; revision 1 is that schema, so no admissible guest is sent a manifest it cannot read.
- The runner image and the server are deployed together, as the deployment guide asks, so no bridge rule infers a revision from unrelated greeting fields.
