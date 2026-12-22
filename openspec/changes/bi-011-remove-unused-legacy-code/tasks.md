# Implementation and delivery tasks

## Plan context

- Change name: `bi-011-remove-unused-legacy-code` (appears in every delivering branch and commit/PR subject).
- Related changes: BI-077, BI-042, BI-043, BI-071, BI-040, BI-032, BI-034 and draft #1143 (BI-078 to BI-081); see the [proposal](proposal.md#change-identity-and-linked-items) and the design's "Effect on other changes".
- Artifacts: [proposal](proposal.md), [design](design.md), delta specs under `specs/`, [notes](notes.md).
- Reuse decision: deletion in the existing stack; no package added.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

Every task starts by re-running the brief's search for its family (main specs and active deltas, by version, profile, stage and behaviour), re-reading its delta against `main`, and recording any new hit in its delta, the design's deferred list or `notes.md`. Every task with a migration names its wipe in the PR body (design, "Wipe scope per PR").

## Task map and dependencies

| Task | Type        | Outcome                                                                     | Prerequisites                                              |
| ---- | ----------- | --------------------------------------------------------------------------- | ---------------------------------------------------------- |
| 1    | Refactor    | One outdated rule per guest protocol family (delivered as #1144)            | None                                                       |
| 2    | Removal     | Dead tables, CHECK values, lane reads, test-only versions, unreachable wording | None                                                    |
| 3    | Removal     | `legacy` evidence format; the lane offer joins the family rule              | Task 1 merged                                              |
| 4    | Removal     | VM credential import and rollback; settings rollback columns                | BI-040 merged through task 11.1; #1138 merged               |
| 5    | Removal     | Frontend reads of `/6` work                                                 | BI-077 PR-D merged                                         |
| 6    | Removal     | Plain provider route and its VM test support                                | BI-077 PR-D merged                                         |
| 7    | Removal     | `/6` input, proposals, profiles and branches                                | Tasks 5 and 6 merged                                       |
| 8    | Removal     | Review and media-input version forks                                        | None                                                       |
| 9    | Removal     | Capture snapshot byte-keeping omissions                                     | #1138 merged                                               |
| 10   | Migration of readers | Batch capture context derived from the settings intent             | Task 9 merged                                              |
| 11   | Removal     | Effects cutover and activation; pre-0065 readers                            | BI-042 PR-Z merged (PR-E, #1145, has merged)               |
| 12   | Removal     | Effects plans `/1`–`/3` and the plans before them; fixtures on `/4`        | Task 11 merged                                             |
| 13   | Removal     | `documentary-crop/1`                                                        | None                                                       |
| 14   | Replacement | Operator rotated crops as `bench-intake-view/2`; `documentary-rotated-region/1` removed | Task 13 merged                                  |
| 15   | Removal     | Read-level negotiation and older-server fallbacks                           | BI-032 and BI-040 synced                                   |
| 16   | Sync and archive | Deferred deltas added, specs synced, change archived                   | Every other PR merged                                      |

## PR delivery map

| Bundle | Outcome and included work | Task/checklist coverage | Why this boundary is sensible | Prerequisites and merge order | Base, branch and subject | Verification and merge gates |
| ------ | ------------------------- | ----------------------- | ----------------------------- | ----------------------------- | ------------------------ | ---------------------------- |
| PR-A | Guest greeting lists replaced by one rule per family | 1 | Delivered on its own before this plan | None | `main`; `refactor/bi-011-outdated-guest-rule`; `refactor(bi-011-remove-unused-legacy-code): one outdated-version rule for guest services` | As in #1144 |
| PR-B | Dead tables, values and reads; test-only versions; `batches` fallback; wording | 2 | Nothing writes any of it; can start now | None | `main`; `refactor/bi-011-remove-unused-legacy-code-dead-state`; `refactor(bi-011-remove-unused-legacy-code): drop tables and reads nothing writes` | Common gates (below); migration test; `ProcessingShell.feature.test.tsx` |
| PR-C | `legacy` evidence format; `bench-lane/` family rule | 3 | Same coordinator and guest seam as PR-A; BI-078 waits for it | PR-A merged | `main`; `refactor/bi-011-remove-unused-legacy-code-vm-guards`; `refactor(bi-011-remove-unused-legacy-code): refuse outdated evidence and lane offers by rule` | Common gates; the VM functional files named in task 3; `pnpm test:deployment:smoke` |
| PR-D | Credential import, rollback and settings rollback columns | 4 | Waits for BI-040's own use of them | BI-040 task 11.1 and #1138 merged | `main`; `refactor/bi-011-remove-unused-legacy-code-credential-rollback`; `refactor(bi-011-remove-unused-legacy-code): remove the pre-BI-040 credential import and rollback` | Common gates; settings and credential integration files |
| PR-E | Frontend stops reading `/6` work | 5 | Lets PR-G change contracts without a frontend rewrite | BI-077 PR-D merged | `main`; `refactor/bi-011-remove-unused-legacy-code-frontend-6`; `refactor(bi-011-remove-unused-legacy-code): remove the Inventory step and earlier proposal views` | Common gates; frontend checks |
| PR-F | Plain provider route and its VM test support | 6 | VM-specific and large; BI-077 hands it here | BI-077 PR-D merged | `main`; `refactor/bi-011-remove-unused-legacy-code-plain-route`; `refactor(bi-011-remove-unused-legacy-code): remove the plain provider route` | Common gates; VM functional files; `pnpm test:deployment:smoke` |
| PR-G | `/6` input, proposals, profiles and branches | 7 | The single place `/6` leaves the server and contracts | PR-E and PR-F merged | `main`; `refactor/bi-011-remove-unused-legacy-code-input-6`; `refactor(bi-011-remove-unused-legacy-code): remove the /6 pipeline` | Common gates; Processing and agents files in task 7; known-issue rechecks |
| PR-H | Review and media-input forks | 8 | Review and media only; can start now | None | `main`; `refactor/bi-011-remove-unused-legacy-code-review-bytes`; `refactor(bi-011-remove-unused-legacy-code): give review and media documents one version` | Common gates; review and preparation files |
| PR-I | Capture snapshot omissions | 9 | Same files as #1138 | #1138 merged | `main`; `refactor/bi-011-remove-unused-legacy-code-capture-bytes`; `refactor(bi-011-remove-unused-legacy-code): always write capture snapshot fields` | Common gates; capture files |
| PR-J | Capture intent readers moved; legacy context row gone | 10 | A migration of readers, reviewed on its own | PR-I merged | `main`; `refactor/bi-011-remove-unused-legacy-code-capture-intent`; `refactor(bi-011-remove-unused-legacy-code): read batch context from the settings intent` | Common gates; capture, Processing and Review files |
| PR-K | Cutover and activation machinery; pre-0065 readers | 11 | Mostly tests; changes deployment schema | BI-042 PR-Z merged | `main`; `refactor/bi-011-remove-unused-legacy-code-cutover`; `refactor(bi-011-remove-unused-legacy-code): remove the effects cutover and activation` | Common gates; execution and operations files |
| PR-L | Effects `/1`–`/3`, stock and media plans, old capabilities; fixtures on `/4` | 12 | Large fixture move, reviewed apart from PR-K's schema | PR-K merged | `main`; `refactor/bi-011-remove-unused-legacy-code-effects`; `refactor(bi-011-remove-unused-legacy-code): keep only effects plan 4 and later` | Common gates; apply and preparation flow tests on `/4` |
| PR-M | `documentary-crop/1` | 13 | Decoder and contracts only; can start now | None | `main`; `refactor/bi-011-remove-unused-legacy-code-crop-recipe`; `refactor(bi-011-remove-unused-legacy-code): remove the unproduced crop recipe` | Common gates; media-decoder tests |
| PR-N | Operator rotated crops as `bench-intake-view/2`; `documentary-rotated-region/1` removed | 14 | Shares `MediaRecipe`, `requireMediaRecipeBounds` and `decode.ts` with PR-M | PR-M merged | `main`; `refactor/bi-011-remove-unused-legacy-code-rotated-region`; `refactor(bi-011-remove-unused-legacy-code): derive rotated selections as views` | Common gates; decoder, crop dialog and media pipeline tests |
| PR-O | Read levels and older-server fallbacks | 15 | Waits for two other changes' requirements | BI-032 and BI-040 synced | `main`; `refactor/bi-011-remove-unused-legacy-code-read-levels`; `refactor(bi-011-remove-unused-legacy-code): remove read-level negotiation` | Common gates; bootstrap and live feature tests |
| PR-Z | Deferred deltas, sync and archive | 16 | Closes the change once all delivered work has merged | Every other bundle merged | `main`; `docs/bi-011-remove-unused-legacy-code-archive`; `docs(bi-011-remove-unused-legacy-code): sync specs and archive` | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge |

Common gates for every delivery PR: `pnpm test`, `pnpm lint:readability`, `pnpm format:check`, `pnpm test:obligations`, `pnpm docs:check`, `pnpm contracts:check` when contracts change, frontend typecheck, lint, tests and build when the frontend changes, the named PostgreSQL and functional files through `pnpm db:intake test:files` (full tiers in CI), the identifier `git grep` in the PR body, impact analysis before each commit, local review rounds, CI green.

## 1. One outdated rule per guest protocol family

- PR delivery: PR-A ([#1144](https://github.com/MitchReyno/InvenTree-Importer/pull/1144)).
- Outcome: `guest-services.ts` replaces `LEGACY_STATUS_PROTOCOLS`, `LEGACY_CATALOG_PROTOCOL`, `LEGACY_COMMAND_PROTOCOLS` and `LEGACY_SERVICE_PROTOCOLS`; an earlier greeting in a family reports that service outdated.
- Scope and approach: as delivered; earlier versions only, so a newer greeting is not called outdated. No spec delta: "Guest image from before the status protocol" already says "an earlier protocol version".
- Prerequisites: none.
- Acceptance: the six previously listed greetings, and only they, are outdated today.
- Verification: as in #1144's body.
- Risks and decisions: the lane check is left to task 3 (design D5).

- [x] 1.1 #1144 merged into `main` (`b6864d47`).

## 2. Dead tables, values, lane reads and unreachable wording

- PR delivery: PR-B.
- Outcome: nothing is kept that nothing writes, and the specs stop describing a deployment without agent sessions.
- Scope and approach:
  - Drop `processing_dependency` (and its join in `selectDispatchableCommands`), `research_receipt`, `agent_vm_drain_fence`, `agent_session_parked` and `agent_session_drain_turn`, with their grants (`processing/grants.ts`, `operations/grants.ts`), schema entries, `table-ownership.json` entries and the fence in `tooling/dev/wipe-batches.cjs` `KEPT_TABLES`.
  - Drop `processing_lane.attempt_id`, its grant, `heldLaneJob` and the lane joins in `header/active-sessions.repository.ts` and `agents/session/session-list.repository.ts`; remove `lane_occupied` from `contracts/src/header.ts` and `processing.ts`, `header/work.service.ts` and `ActivityPopover.tsx`, and the fixtures that set it.
  - Narrow `processing_job_stage_check` (no `reading`, `identifying`) and `processing_profile_version_pair_check` (no `native-agent/1`, `shared-vm-agent/2`, `/3`, `synthetic-research/1`, `/2`, `restricted-research-stub/1`), deleting those profile rows (design D6).
  - Delete tests that only exercise proposal `/2` and `/4`, `bench-intake-live/1` and `/2`, `bench-intake-answer/1`, `examine-identity/1`, `native-agent/1` and `shared-vm-agent/2`, `/3`; keep the "Protocol mismatch" and "Retired VM profile configured" refusal tests.
  - Remove the `batches` fallback from `AgentSessions.tsx` and `ProcessingProof.tsx`.
  - Docs: `processing/ARCHITECTURE.md` (lane and dependency), `agents/ARCHITECTURE.md` (the Agents read), `frontend/ARCHITECTURE.md` (header lane wording), `tooling/deployment/README.md` ("no agent sessions in this deployment").
  - Deltas: `header-workflow-status` "An idle summary needs proof", `processing-lot-forming`, `review-records` "Steering routed to the proposing step", `review-workspace` "Review map". The last three are wording: confirm the code already follows them (`AskControl.tsx`, `TellExamine.tsx`, `examine-trigger.service.ts:133-139`).
- Prerequisites: none.
- Acceptance: the four deltas; the migration applies and fails on a retained reference; `occupies_lane` is true only for a slot.
- TDD approach: RED: a masthead feature test where a session of another target holds a slot and the batch reads "no agents working" fails while `lane_occupied` is read; a migration test expecting the tables gone fails. GREEN: remove and migrate.
- Verification: common gates; `processing/attempts` and `header` integration files; `ProcessingShell.feature.test.tsx` (`workflow-status`); `routes.start.integration.test.ts` (`processing-start`).
- Risks and decisions: a retained dev database referencing a retired profile is refused until wiped (design D6).

- [ ] 2.1 Re-run the search; confirm no writer of each dropped table, column and value, and that the three wording deltas match the code.
- [ ] 2.2 RED: masthead and migration regressions.
- [ ] 2.3 Migration: drop tables, column and grants; narrow both CHECKs; delete the retired profile rows (D6).
- [ ] 2.4 Remove the reads, the contract field and its frontend uses; update `wipe-batches.cjs` and `table-ownership.json`.
- [ ] 2.5 Delete the test-only version tests, keeping the required refusals.
- [ ] 2.6 Remove the `batches` fallback.
- [ ] 2.7 Update the four docs; run the common gates and the named files.

## 3. Outdated evidence format and lane offer by rule

- PR delivery: PR-C.
- Outcome: the `legacy` evidence format is refused; an earlier `bench-lane/` offer is reported outdated by the family rule, with no version constant.
- Scope and approach: `shared-vm/evidence/evidence-release.ts`, `stage-evidence.ts`, `mcp-proxy.ts` and the guest staging path accept only `current`; `lane-offers.ts` drops `LEGACY_OFFER` and `outdatedOfferRoute` in favour of a `bench-lane` family in `guest-services.ts`. `noteOutdatedLane` and the greeting-without-lane refusal stay (design D5). Docs: `tooling/deployment/dispatch.md`, `agents/worker.md`. Deltas: "Configurable VM evidence delivery", "Tool workers negotiate evidence release confirmation", "Guest-staged evidence matches the delivered image".
- Prerequisites: PR-A merged.
- Acceptance: the three deltas; an earlier lane offer still reports the route outdated; a current offer is admitted.
- TDD approach: RED: a guest staging test that a `legacy`-labelled envelope is refused before exposure fails today. GREEN: remove the legacy path.
- Verification: common gates; `guest-services.test.ts`, `shared-vm-startup.test.ts`, `shared-vm-lanes.functional.test.ts`, `shared-vm-deliveries.functional.test.ts`, `shared-vm-tool-images.functional.test.ts` (`agent-turn`, `agent-web-tools`); `pnpm test:deployment:smoke`.
- Risks and decisions: a guest image built before release confirmation is refused, as it already is at negotiation; `pnpm vm:setup` rebuilds it.

- [ ] 3.1 Re-run the search; confirm no current producer of `legacy` (the tool server sends `current`, `agents/tools/server.ts:310`).
- [ ] 3.2 RED: refusal regression for a `legacy` envelope; family-rule test for `bench-lane/1`.
- [ ] 3.3 Remove the legacy format on both sides and the lane constant; extend `guest-services.ts`.
- [ ] 3.4 Update docs; run the common gates, the named files and the deployment smoke.

## 4. Credential import, rollback and settings rollback columns

- PR delivery: PR-D.
- Outcome: the guest no longer imports pre-version stores or rebuilds the older layout, and the settings save writes no rollback columns.
- Scope and approach: `shared-vm/credentials/credential-import.ts` and its calls in `credential-start.ts`, `credential-rollback.ts`, `shared-vm/rollback-main.ts`, `tooling/deployment/bridge/credential-rollback.sh`, `tooling/deployment/release.md`; `legacySelection` in `agents/settings.service.ts` and `settings.repository.ts`, and a migration dropping the rollback columns. Recheck BI-040's synced `shared-vm-execution` scenarios about older images ("Older image after an upgrade") and add any delta needed.
- Prerequisites: BI-040 merged through task 11.1 (which still uses import and rollback); #1138 merged (it edits the settings service).
- Acceptance: a fresh guest store opens without import; a settings save writes only per-provider rows.
- TDD approach: RED: a settings repository test that a save leaves no rollback columns fails. GREEN: remove.
- Verification: common gates; `settings.service.save-receipts.integration.test.ts`, `credential-routes.integration.test.ts` (`settings-agents`); credential worker unit tests.
- Risks and decisions: a VM still on a pre-BI-040 store needs re-sign-in after `pnpm vm:setup`; say so in the PR body.

- [ ] 4.1 Re-run the search, including BI-040's synced specs; confirm task 11.1 is done.
- [ ] 4.2 RED: settings regression.
- [ ] 4.3 Remove import, rollback and rollback columns with their migration and docs.
- [ ] 4.4 Run the common gates and the named files.

## 5. Frontend reads of `/6` work

- PR delivery: PR-E.
- Outcome: the frontend shows Match for every batch, with no Inventory step, drawer, Locations ask box, header Inventory row or `/5`–`/6` proposal display.
- Scope and approach: Processing › Inventory and its drawer, `Batch.tsx`/routing for the step, the Records Locations ask box, the header stage rows, the retained-proposal display in review records, and frontend fixtures naming `native-agent/2` or `/5`–`/6` proposals. Contracts keep the types until PR-G. Deltas: "Stage rows in workflow details", "Locations view", REMOVED "Inventory step page" and "Inventory session drawer".
- Prerequisites: BI-077 PR-D merged (no configuration seals `/6`; the dev batches are wiped).
- Acceptance: the four deltas; an old `/processing/inventory` link lands on the batch's default step.
- TDD approach: RED: `ProcessingShell.feature.test.tsx` expecting no Inventory row or step for a batch with no lead fails. GREEN: remove.
- Verification: common gates; frontend checks; `ProcessingShell.feature.test.tsx` (`workflow-status`), `App.capture-review.feature.test.tsx` (`review-lots-records`), `App.navigation.feature.test.tsx` (`batch-navigation`).
- Risks and decisions: none beyond the deferred BI-071 scenario (design).

- [ ] 5.1 Re-run the search; confirm BI-077 PR-D merged and the wipe ran.
- [ ] 5.2 RED: feature regressions.
- [ ] 5.3 Remove the step, drawer, ask box, row, proposal display and fixtures.
- [ ] 5.4 Run the common gates and frontend checks.

## 6. Plain provider route

- PR delivery: PR-F.
- Outcome: the coordinator, guest and relay have no plain provider lane; VM tests drive the tool route.
- Scope and approach: the `…:plain` lane in `coordinator.ts`, the guest's plain provider path (`shared-vm/turns/guest-turn.ts`), relay `plain` mode (`tooling/deployment/bridge/relay.mjs`, keeper container specs), `VM_PROFILES` and `vmAgentProfile`'s `shared-vm-agent/1`, `requirePreviewRelay`, and the test support (`tests/support/guest-turn.ts`, `vm-hops.ts`, `vm-lanes.ts`) moved onto the tool route. The general relay's `none none plain` spelling (`lane-offers.ts:35`) is checked and kept if it names something else.
- Prerequisites: BI-077 PR-D merged.
- Acceptance: no plain lane can be offered or admitted; every VM functional file passes on the tool route.
- TDD approach: refactor of test support first (characterisation: the moved files pass unchanged in behaviour), then removal; a regression that a plain lane offer is refused.
- Verification: common gates; `concurrent-relay-turns`, `tests/agents/shared-vm`, `shared-vm-lanes`, `shared-vm-lane-sequence`, `coordinator.deadlines`, `coordinator.turn-capacity` functional files (`agent-turn`); `pnpm test:deployment:smoke`.
- Risks and decisions: draft #576 edits the same test support; whichever lands second rebases. BI-078 starts after this (design Q1, Q6).

- [ ] 6.1 Re-run the search; confirm BI-077 PR-D merged and nothing selects the route.
- [ ] 6.2 Move the VM test support to the tool route; run the VM functional files.
- [ ] 6.3 RED: plain-offer refusal regression; GREEN: remove the route in coordinator, guest and relay.
- [ ] 6.4 Update `agents/worker.md`, `tooling/deployment/dispatch.md`; run the common gates and smoke.

## 7. The `/6` pipeline

- PR delivery: PR-G.
- Outcome: no `bench-intake-input/6`, no proposal `/1` default, `/5` or `/6`, no `native-agent/2` or `shared-vm-agent/1`, and no `/6` branch in Processing or agents.
- Scope and approach:
  - Contracts: the `/6` input, `ProcessingProposalV5`, `V6`, `SessionProposal`, their place in `RetainedSessionProposal` and `ProcessingProposal`, `SessionProposeArgs`, the profile literals; regenerate.
  - Server: `configuredInputVersion`, `leadInputVersion` and `batchInputVersion` reduce to `/7`; every input-version branch in the Processing and agents files the proposal counts; the Inventory stage (`session-input.ts`, `claim-gate.service.ts`, `header/imports.service.ts`); `selectProposalKinds`' and currentness's `/1` default; the synthetic `/5` writers; `sessionProfiles` entries; the propose tool's `/6` description.
  - Migration: delete the two profiles' rows and stage instructions; narrow `processing_job_stage_check` (no `inventory`) and the profile CHECK.
  - Docs: `processing/ARCHITECTURE.md`, `agents/stages.md`, `processing-coordination` Purpose recheck after BI-077 PR-Z.
  - Deltas: "Structured catalogue proposals" (REMOVED), "Successors start on a stable identity", "Stage sessions get only live groups' instructions", "Processing start command", "Approval checks the latest search", "Confirmed images and gap fills become effects".
  - Known issues: recheck #386, #411, #412 and #1043 on `/7`; `Fixes #n` for each whose only path was `/6`, removing its `TODO(#n)` (`handlers.service.ts:1686`, `synthetic-lead.ts:1504`, `claim-gate.service.ts:46`); recheck #393, #394, #410 and #506 and update their issues.
- Prerequisites: PR-E and PR-F merged.
- Acceptance: the six deltas; a start naming `inventory` is refused; the migration fails on a retained `/6` row.
- TDD approach: RED: a start test that `inventory` is refused, and a currentness test that a proposal without `schema_version` is refused rather than read as `/1`, fail today. GREEN: remove.
- Verification: common gates; `routes.start.integration.test.ts`, `session-worker.functional.test.ts` (`processing-start`); `stage-briefs.functional.test.ts`, `examine-lead.integration.test.ts`, `match.integration.test.ts`, `facts-identity-sequence.integration.test.ts`, `synthetic-lead.sequence.test.ts` (`processing-examine`, `processing-stages`, `processing-match`, `processing-rework`).
- Risks and decisions: BI-079 and BI-080 rebase on this; land it before their bundles that touch the same files.

- [ ] 7.1 Re-run the search; confirm PR-E and PR-F merged and BI-077's wipe ran.
- [ ] 7.2 RED: start and currentness regressions.
- [ ] 7.3 Remove the contracts and regenerate.
- [ ] 7.4 Remove the server branches, Inventory stage and defaults; migration for profiles and CHECKs.
- [ ] 7.5 Recheck the eight known issues; close or update each, removing fixed `TODO`s.
- [ ] 7.6 Update docs; run the common gates and the named files.

## 8. Review and media-input forks

- PR delivery: PR-H.
- Outcome: each review and media-input document has one version with every field present (design D2); a Part attachment is refused by its destination (D4).
- Scope and approach: `review/model.ts` (`lotFactsVersion` and the lot facts at `:474-494`, the part facts at `:453-462`, `retain`'s optional wrap at `:298-347`, `manual-selection` at `:690-707`), `media/inputs.service.ts:243-255`, `media/input-manifest.ts:39`, `processing/model.ts:288-293` (drop the version test, keep the destination test), `contracts/src/media.ts` (`MediaInputManifestV1`, `MediaInputManifestV2` and the union). Docs: `capture/README.md:44` and `processing/ARCHITECTURE.md:40,74`, which describe `/1` and `/2`. The field list per document is in design D2.
- Prerequisites: none.
- Acceptance: one version per document; a `/3` manifest with a Part attachment is refused with `unsupported_processing_input`.
- TDD approach: RED: document-bytes tests for each absent part and the D4 refusal test fail or are missing today. GREEN: remove the forks.
- Verification: common gates; `operator-review.integration.test.ts`, `manual.functional.test.ts`, `routes.preparation-tree.integration.test.ts` (`review-lots-records`, `approval-prepare`, `review-dismiss-warning`).
- Risks and decisions: a newest schema that cannot express an empty part is bumped instead (D2).

- [ ] 8.1 Re-run the search (`manual-lot-review`, `manual-part-review`, `manual-subject-review`, `manual-selection/`, `media-inputs/`, `MediaInputManifest`); on 2026-12-22 only `review/model.ts` names the review versions and no decoder reads them, and the manifest readers are `processing/model.ts`, `media/input-manifest.ts` and tests. Confirm each newest version admits every case.
- [ ] 8.2 RED: document-bytes and Part-attachment regressions.
- [ ] 8.3 Remove the forks and the older media-input schemas; regenerate contracts.
- [ ] 8.4 Run the common gates and the named files.

## 9. Capture snapshot fields

- PR delivery: PR-I.
- Outcome: the Capture snapshot always writes its fields (design D2), and `capture/README.md` drops the "legacy bytes" rule.
- Scope and approach: `capture/capture.service.ts:189-280`, `contracts/src/capture.ts` optional fields that become required, `capture/README.md:38,71`.
- Prerequisites: #1138 merged.
- Acceptance: every snapshot field is present; review and Processing digests are stable for the same capture.
- TDD approach: RED: a snapshot test expecting each field on an empty batch fails. GREEN: always write.
- Verification: common gates; `capture.integration.test.ts`, `capture-settings.integration.test.ts` (`capture-create-batch`, `capture-edit-lots`); frontend checks if the contract tightens.
- Risks and decisions: snapshot size grows slightly; the capacity check (`:285`) still applies.

- [ ] 9.1 Re-run the search; list each omitted field and its readers.
- [ ] 9.2 RED: snapshot regression.
- [ ] 9.3 Always write the fields; tighten the contract; update the README.
- [ ] 9.4 Run the common gates and the named files.

## 10. Batch capture context from the settings intent

- PR delivery: PR-J.
- Outcome: readers derive the batch context from the settings intent; the save stops inserting the batch-level `capture_context` row; `captureIntentFromLegacy` and `nextLegacyContext` go (design D7).
- Scope and approach: a Capture read for the effective batch context; readers in `processing/model.ts:228`, `brief/brief.service.ts:365`, `match/search.service.ts:549-555`, `review/model.ts:453,472`, `capture/operator-commands.service.ts:117-122,161-162`, `effectiveSettingsIntent` users; `settings-intent.service.ts:310-327`; `contracts/src/capture-intent.ts`.
- Prerequisites: PR-I merged.
- Acceptance: each reader gets the same context the dual write would have stored; no batch-level row is written.
- TDD approach: RED: a sequence test over settings saves, lot splits and merges comparing the derived context with what the dual write stores, run before removal (it passes), then a test that no batch-level row is written (fails). GREEN: move readers, remove the write.
- Verification: common gates; `capture-settings.integration.test.ts`, `batch-settings-journey.functional.test.ts` (`capture-create-batch`), `stage-briefs.functional.test.ts`, `match.integration.test.ts`.
- Risks and decisions: lot-level rows stay; 10.1 records any reader that needs the batch-level row.

- [ ] 10.1 Re-run the search; list every reader of the batch-level row and confirm lot-level readers do not need it.
- [ ] 10.2 Characterisation: derived context equals the stored one across the sequence.
- [ ] 10.3 Move each reader to the derived read.
- [ ] 10.4 RED then GREEN: stop the batch-level write; remove the two helpers.
- [ ] 10.5 The `settings` and `defaults` capture change kinds (`contracts/src/capture.ts:99,113`) and their `settings_intent_superseded` refusal (`capture/capture.service.ts:588-595`) serve clients from before the settings intent; no client sends them now, only tests and `tests/support/manual.ts`. If `batch_settings` covers every field they write, move those callers to it and remove both kinds and the refusal; otherwise record in `notes.md` which field keeps them.
- [ ] 10.6 Run the common gates and the named files.

## 11. Effects cutover, activation and pre-0065 readers

- PR delivery: PR-K.
- Outcome: no cutover, activation, retained-deployment or bind code; one deployment per target.
- Scope and approach: `execution/cutover-policy.service.ts`, `cutover.service.ts`, `cutover-bind.service.ts`, `cutover.repository.ts`, `review/cutover.service.ts`, `operations/effects-activation.service.ts` and `-main.ts`, `operations/retained-apply*.ts`, `activation-lock.repository.ts`, `dev/retained-grants.ts`, the pre-0065 paths in `review/runner/runner-config.ts` and `deployments.repository.ts`, their tests and support, `execution/cutover.md` and the architecture sections that cite it, `tooling/deployment/host-apply.compose.yaml`, `release.md` and `credentials.md` entries. Migration: drop `executor_retained_deployment`, `executor_effects_cutover`, `executor_effects_switch`; replace `0065`'s partial unique indexes with one deployment per target (checking `0069`'s references).
- Prerequisites: BI-042 PR-Z merged, so its `apply-execution` delta, which keeps the `/2`→`/3` switch scenarios, has synced (design D8).
- Acceptance: a second deployment for a target is refused by the index; the remaining apply flows pass.
- TDD approach: RED: an index test that a second deployment per target is refused fails while the partial indexes stand. GREEN: migrate and remove.
- Verification: common gates; `manual.functional.test.ts`, `manual-runner.functional.test.ts` (`apply-run`, `apply-cancel-recover`, `target-protection`), `operations.functional.test.ts` (`operations-maintenance`).
- Risks and decisions: the apply-execution scenarios about the `/2`→`/3` switch are deferred deltas (BI-042, BI-043).

- [ ] 11.1 Re-run the search; confirm BI-042 has synced and list what it left. Separate the `/2`→`/3` effects activation from the external activation gate ("Apply external activation gate"), which stays, and keep any helper the gate still reads.
- [ ] 11.2 RED: one-deployment-per-target regression.
- [ ] 11.3 Remove the machinery, readers, tests and docs; migration.
- [ ] 11.4 Run the common gates and the named files.

## 12. Effects plans before `/4`

- PR delivery: PR-L.
- Outcome: only effects plan `/4` and later remain; fixtures default to `/4`.
- Scope and approach: `EFFECTS_VERSIONS`, the `fourth`, `stage` and `records` flags and their branches (`effects-plan.ts`, `apply.service.ts`, `authority.service.ts`), `effects-capability.ts`, `contracts/src/manual.ts`, `bench-stock-plan/1` (`execution/plan.ts` and about 15 readers), `bench-media-plan/1`, `owned-fake-stock/1`, `owned-fake-media/1` (with its `pnpm dev` profile field: `dev/state.ts:259`, `review/runner/runner-config.ts:117-120,164`, `runner-main.ts:30`, `inventory/transport.ts:38`; design D8), keeping the `/3`-named stage-effects code `/4` runs through (`stage-effects-plan.ts`, `stage-effects-scope.ts`), `preparation-tree.ts`, `IMPORT_REFERENCE_PLANS` in `RoundOutcome.tsx`, frontend fixtures; `manualFixture` defaults to `/4` and its ~194 callers drop the old options. Migration: delete retired deployments (D6) and narrow `executor_deployment.capability`.
- Prerequisites: PR-K merged.
- Acceptance: a plan or deployment before `/4` is refused; every apply flow passes on `/4`.
- TDD approach: RED: decoding a `bench-effects-plan/3` is refused (fails today). GREEN: remove; move fixtures, keeping each test's assertion.
- Verification: common gates; `manual.functional.test.ts`, `manual-runner.functional.test.ts`, `stage-preparation.functional.test.ts`, `record-effects.functional.test.ts`, `routes.preparation-tree.integration.test.ts` (`approval-prepare`, `apply-run`, `apply-attachments`, `apply-cancel-recover`, `target-protection`).
- Risks and decisions: a developer's earlier mock namespace is refused and replaced with a fresh one (design D8). The main spec trails the code until BI-043 syncs (Q5, accepted). PR-L writes the `changes-commit` "Added" delta, which is free once BI-042 has synced.

- [ ] 12.1 Re-run the search; confirm `/4` sends every attachment without `owned-fake-media/1` (`apply.service.ts:85-88`, `runner-config.ts:125`), and list the stage-effects code `/4` shares with `/3`.
- [ ] 12.2 RED: old-plan refusal regression.
- [ ] 12.3 Move `manualFixture` and its callers to `/4`; run the affected files.
- [ ] 12.4 Remove the versions, plans and capabilities; migration; regenerate contracts.
- [ ] 12.5 Run the common gates and the named files.

## 13. Unproduced crop recipe

- PR delivery: PR-M.
- Outcome: `documentary-crop/1` is gone. `bench-intake-view/1` stays: it is the current recipe for question figures (design D10, proposal non-goals).
- Scope and approach: `contracts/src/media.ts` (`LegacyMediaRecipe` and its place in `MediaRecipe` and `MediaDerivedRecipe`), `contracts/src/media-geometry.ts` (`requireMediaRecipeBounds`'s axis-aligned branch), `media-decoder/src/decode.ts:387-395` (the extract-and-rotate path), `media-decoder/README.md`, `contracts/generated/api.d.ts` (regenerated), and the tests that build the recipe: `contracts/src/media-geometry.contract.test.ts`, `media-decoder/src/decode.renditions.test.ts`, and `intake-server/src/media/` `decoder-runner.functional.test.ts`, `media-removal.integration.test.ts`, `media.functional.test.ts` and `media-backfill.functional.test.ts`. Move those tests that need any crop to `documentary-rotated-region/1` at 0°, which PR-N then moves to `/2`.
- Prerequisites: none.
- Acceptance: a `derive` naming `documentary-crop/1` is refused by the contract, and the decoder refuses it as input.
- TDD approach: RED: a contract test that `MediaRecipe` rejects `documentary-crop/1` fails today. GREEN: remove.
- Verification: common gates; media-decoder tests per `media-decoder/TESTING.md`; contracts tests; `media.functional.test.ts` (`capture-media-pipeline`).
- Risks and decisions: none known. On 2026-12-22 no source outside tests produces the recipe.

- [ ] 13.1 Re-run the search for `documentary-crop/1` and `LegacyMediaRecipe`; confirm no producer outside tests.
- [ ] 13.2 RED: contract refusal regression.
- [ ] 13.3 Remove the recipe, its decoder path and its bounds branch; move the tests; regenerate contracts.
- [ ] 13.4 Run the common gates and the named files.

## 14. Operator rotated crops as `bench-intake-view/2`

- PR delivery: PR-N.
- Outcome: the crop dialog saves `bench-intake-view/2` recipes with any rotation (quarter turns plus an angle in (−45°, 45°]); `documentary-rotated-region/1`, `RotatedMediaRecipe`, `rotatedMediaRegion` and `decodeRotatedRegion` are gone (design D10).
- Scope and approach:
  - Contracts: `MediaLitViewGeometry` and `VIEW_MAX_TURN_MILLIDEGREES` in `contracts/src/media.ts`; `MediaLitViewRecipe` uses it; `MediaViewRecipe` (`/1`) keeps `MediaViewGeometry`. `viewLayout` checks the window's centre, not the unturned box, for `/2`. `MediaRecipe` (the `derive` command's recipe) becomes `MediaLitViewRecipe`; `MediaDerivedRecipe` drops the old recipes; `requireMediaRecipeBounds` becomes a `/2` check that the page matches and `viewLayout(recipe, 'full').guard === 1`.
  - Server: `media/edit.service.ts:110-131` compares `page_width` and `page_height`; `media/projection.ts` parses one recipe family.
  - Decoder: `decode.ts` drops the rotated-region branch; `rotated-region.ts` keeps `sampleRotatedWindow` only.
  - Frontend: `frontend/src/media/crop-model.ts` (`cropRecipe`, `sameRotatedRecipe`, and the inverse that reopens a saved crop) and `MediaCropDialog.tsx:116-120`.
  - Docs: `intake-server/media.md`, `media-decoder/README.md`.
  - Delta: `capture-media` "Media immutable derived crops" (written).
- Prerequisites: PR-M merged.
- Acceptance: the delta's scenarios; a saved crop reopens to the same frame; Images `/2` crops and their corner guard behave as before.
- TDD approach: RED: a parity test rendering frames at 0°, 7°, 45°, 90°, 130° and 300° as both recipes, comparing pixels (expected equal apart from the half-pixel origin rounding); a conversion test that every angle gives one (q, s) pair and round-trips; a `derive` test refusing a `/2` recipe whose guard is below 1. GREEN: switch the producer, then remove the old recipe.
- Verification: common gates; decoder tests (`lit-crop.lit-view.test.ts`, `view.test.ts`, `decode.renditions.test.ts`), contracts geometry tests, crop dialog and crop-model tests, `media.functional.test.ts` (`capture-media-pipeline`).
- Risks and decisions: centres lose sub-pixel precision (at most half a pixel). Agents may now straighten up to 45°; their stage guides still ask for at most 15°. #1121 regroups frontend components; whichever lands second rebases.

- [ ] 14.1 Re-run the search for `documentary-rotated-region/1`, `RotatedMediaRecipe`, `rotatedMediaRegion` and every reader of `bench-intake-view/2`; confirm none infers an Images crop from the version.
- [ ] 14.2 RED: conversion, parity and guard-refusal tests.
- [ ] 14.3 Contract, geometry, server and decoder changes; regenerate contracts.
- [ ] 14.4 Crop dialog and crop model produce and reopen `/2`.
- [ ] 14.5 Remove the old recipe and its code; update docs; run the common gates and the named files.

## 15. Read levels and older-server fallbacks

- PR delivery: PR-O.
- Outcome: no read-level negotiation; the fields it withheld are required; the frontend has no older-server fallback. The `legacy` server mode and the history handling it tests stay (Mitch, 2026-12-22; design D9).
- Scope and approach: `intake-server/src/api/read-level.ts` and its callers (`attention/routes.ts`, `processing/routes.ts`, `agents/routes.ts`, `header/routes.ts`), `READ_LEVEL` and `READ_LEVEL_HEADER` in `contracts/src/client-level.ts`, the fields it strips, and `settings_revision`, `paused`, `attempt_id` and `seq` after confirming each is always sent; `frontend/src/agents/model-catalog.ts:199-201`, `processing/continuation.ts:55-61`, `processing/session-history.ts:457-464` (which `ProcessingJobCard.tsx` reads). Docs: `agents/catalogue.md`, `agents/diagnostics.md`. Not touched: `CLIENT_LEVEL`, `HISTORY_HEADER`, `UPDATE_REQUIRED_HEADER`, `api/client-level.ts`, the frontend's history-less fallback and `update_required` latch, and `legacyReply` in `frontend/src/test/app-feature.tsx`. Deltas: BI-032's "A build that doesn't read continuations" and BI-040's "A tab left open across the update", once both have synced.
- Prerequisites: BI-032 and BI-040 synced.
- Acceptance: every read returns the fields; the `server.legacy` tests in `App.bootstrap.feature.test.tsx`, `App.restore-handoff.feature.test.tsx` and `App.restore-boundary.feature.test.tsx` pass unchanged.
- TDD approach: RED: a contract test that each field is required fails today.
- Verification: common gates; the three feature files above (`access-bootstrap`), `live.integration.test.ts` (`live-updates`).
- Risks and decisions: a tab rolled back to a server older than these fields fails validation on Processing, sessions, agents and Match reads (design D9, accepted with Q3).

- [ ] 15.1 Re-run the search; confirm both syncs and that none of the fields is on a health, bootstrap or Capture read.
- [ ] 15.2 RED: required-field contract tests.
- [ ] 15.3 Remove the negotiation and fallbacks; write the two deltas; regenerate contracts.
- [ ] 15.4 Run the common gates and the named files, including the three `legacy`-mode feature files unchanged.

## 16. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.
- Outcome: delta specs, including every deferred delta, are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.
- Prerequisites: every other task is complete and every other PR bundle has merged.
- Verification: `pnpm openspec:overlap --change bi-011-remove-unused-legacy-code`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 16.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).
- [ ] 16.2 For each row of the design's "Deferred spec deltas", add the delta if its holder has synced and the text remains, or record that the holder removed it; record any still held in `notes.md`.
- [ ] 16.3 Run `pnpm openspec:overlap --change bi-011-remove-unused-legacy-code`, then sync the delta specs into the main specs.
- [ ] 16.4 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
