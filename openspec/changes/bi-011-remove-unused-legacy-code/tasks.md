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
| 10   | Removal     | Pre-intent capture change kinds; batch context only if Q8 chooses derivation | Task 9 merged; Q8                                        |
| 11   | Removal     | Effects cutover, switch, retirement and activation; pre-0065 readers; unconditional claim grants | BI-042 PR-Z merged (PR-E, #1145, has merged) |
| 12   | Removal     | Effects plans `/1`–`/3` and the plans before them; fixtures on `/4`; one deployment per target | Task 11 merged                         |
| 13   | Removal     | `documentary-crop/1`                                                        | None                                                       |
| 14   | Replacement | Only if Q2 stands (Q7): operator rotated crops as `bench-intake-view/2`; `documentary-rotated-region/1` removed | Task 13 merged; Q7 |
| 15   | Removal     | Read-level negotiation, older-server fallbacks, Inventory model selection   | BI-032 and BI-040 synced                                   |
| 16   | Sync and archive | Deferred deltas added, specs synced, change archived                   | Every other PR merged                                      |

## PR delivery map

| Bundle | Outcome and included work | Task/checklist coverage | Why this boundary is sensible | Prerequisites and merge order | Base, branch and subject | Verification and merge gates |
| ------ | ------------------------- | ----------------------- | ----------------------------- | ----------------------------- | ------------------------ | ---------------------------- |
| PR-A | Guest greeting lists replaced by one rule per family | 1 | Delivered on its own before this plan | None | `main`; `refactor/bi-011-outdated-guest-rule`; `refactor(bi-011-remove-unused-legacy-code): one outdated-version rule for guest services` | As in #1144 |
| PR-B | Dead tables, values and reads; test-only versions; `batches` fallback; wording | 2 | Nothing writes any of it; can start now | None | `main`; `refactor/bi-011-remove-unused-legacy-code-dead-state`; `refactor(bi-011-remove-unused-legacy-code): drop tables and reads nothing writes` | Common gates (below); migration test; restricted-role lane lock test; `ProcessingShell.feature.test.tsx` |
| PR-C | `legacy` evidence format; `bench-lane/` family rule | 3 | Same coordinator and guest seam as PR-A; BI-078 waits for it | PR-A merged | `main`; `refactor/bi-011-remove-unused-legacy-code-vm-guards`; `refactor(bi-011-remove-unused-legacy-code): refuse outdated evidence and lane offers by rule` | Common gates; the VM functional files named in task 3; `pnpm test:deployment:smoke` |
| PR-D | Credential import, rollback and settings rollback columns | 4 | Waits for BI-040's own use of them | BI-040 task 11.1 and #1138 merged | `main`; `refactor/bi-011-remove-unused-legacy-code-credential-rollback`; `refactor(bi-011-remove-unused-legacy-code): remove the pre-BI-040 credential import and rollback` | Common gates; settings and credential integration files |
| PR-E | Frontend stops reading `/6` work | 5 | Lets PR-G change contracts without a frontend rewrite | BI-077 PR-D merged | `main`; `refactor/bi-011-remove-unused-legacy-code-frontend-6`; `refactor(bi-011-remove-unused-legacy-code): remove the Inventory step and earlier proposal views` | Common gates; frontend checks |
| PR-F | Plain provider route and its VM test support | 6 | VM-specific and large; BI-077 hands it here | BI-077 PR-D merged | `main`; `refactor/bi-011-remove-unused-legacy-code-plain-route`; `refactor(bi-011-remove-unused-legacy-code): remove the plain provider route` | Common gates; VM functional files; `pnpm test:deployment:smoke` |
| PR-G | `/6` input, proposals, profiles and branches | 7 | The single place `/6` leaves the server and contracts | PR-E and PR-F merged | `main`; `refactor/bi-011-remove-unused-legacy-code-input-6`; `refactor(bi-011-remove-unused-legacy-code): remove the /6 pipeline` | Common gates; Processing and agents files in task 7; known-issue rechecks |
| PR-H | Review and media-input forks | 8 | Review and media only; can start now | None | `main`; `refactor/bi-011-remove-unused-legacy-code-review-bytes`; `refactor(bi-011-remove-unused-legacy-code): give review and media documents one version` | Common gates; review and preparation files |
| PR-I | Capture snapshot omissions | 9 | Same files as #1138 | #1138 merged | `main`; `refactor/bi-011-remove-unused-legacy-code-capture-bytes`; `refactor(bi-011-remove-unused-legacy-code): always write capture snapshot fields` | Common gates; capture files |
| PR-J | Pre-intent capture change kinds; the batch context only if Q8 chooses derivation | 10 | Capture only; small unless Q8 chooses derivation | PR-I merged; Q8 answered | `main`; `refactor/bi-011-remove-unused-legacy-code-capture-intent`; `refactor(bi-011-remove-unused-legacy-code): remove the pre-intent capture change kinds` | Common gates; capture files |
| PR-K | Cutover, switch, retirement and activation machinery; pre-0065 readers; claim grants | 11 | Mostly tests; changes deployment schema and grants | BI-042 PR-Z merged | `main`; `refactor/bi-011-remove-unused-legacy-code-cutover`; `refactor(bi-011-remove-unused-legacy-code): remove the effects cutover and activation` | Common gates; execution and operations files; restricted-role designation test |
| PR-L | Effects `/1`–`/3`, stock and media plans, old capabilities; fixtures on `/4`; one deployment per target | 12 | Large fixture move, reviewed apart from PR-K's schema | PR-K merged | `main`; `refactor/bi-011-remove-unused-legacy-code-effects`; `refactor(bi-011-remove-unused-legacy-code): keep only effects plan 4 and later` | Common gates; apply and preparation flow tests on `/4`; migration duplicate-check test |
| PR-M | `documentary-crop/1` | 13 | Decoder and contracts only; can start now | None | `main`; `refactor/bi-011-remove-unused-legacy-code-crop-recipe`; `refactor(bi-011-remove-unused-legacy-code): remove the unproduced crop recipe` | Common gates; media-decoder tests |
| PR-N | Only if Q2 stands (Q7): operator rotated crops as `bench-intake-view/2`; `documentary-rotated-region/1` removed | 14 | Shares `MediaRecipe`, `requireMediaRecipeBounds` and `decode.ts` with PR-M | PR-M merged; Q7 answered | `main`; `refactor/bi-011-remove-unused-legacy-code-rotated-region`; `refactor(bi-011-remove-unused-legacy-code): derive rotated selections as views` | Common gates; decoder, crop dialog and media pipeline tests |
| PR-O | Read levels, older-server fallbacks and the Inventory model selection | 15 |
 Waits for two other changes' requirements | BI-032 and BI-040 synced | `main`; `refactor/bi-011-remove-unused-legacy-code-read-levels`; `refactor(bi-011-remove-unused-legacy-code): remove read-level negotiation` | Common gates; bootstrap and live feature tests |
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
  - Drop `processing_dependency` (and its join in `selectDispatchableCommands`), `research_receipt`, `agent_vm_drain_fence`, `agent_session_parked` and `agent_session_drain_turn`.
  - Drop `processing_lane.attempt_id` and `lane_occupied`. Keep the lane row as the actor's start and cancel lock: replace `GRANT UPDATE(attempt_id)` with `GRANT UPDATE(actor_id)` and add an immutability trigger, because `SELECT … FOR UPDATE` needs an `UPDATE` grant (design, state table).
  - Narrow `processing_job_stage_check` (no `reading`, `identifying`) and `processing_profile_version_pair_check` (no `native-agent/1`, `shared-vm-agent/2`, `/3`, `synthetic-research/1`, `/2`, `restricted-research-stub/1`), deleting those profile rows (design D6).
  - Delete tests that only exercise proposal `/2` and `/4`, `bench-intake-live/1` and `/2`, `bench-intake-answer/1`, `examine-identity/1`, `native-agent/1` and `shared-vm-agent/2`, `/3`; keep the "Protocol mismatch" and "Retired VM profile configured" refusal tests.
  - Remove the `batches` fallback from `AgentSessions.tsx` and `ProcessingProof.tsx`.
  - Deltas: `header-workflow-status` "An idle summary needs proof", `processing-coordination` "Processing durable command dispatch" (no predecessor check in "Bounded eligible delivery"), `processing-lot-forming`, `review-records` "Steering routed to the proposing step", `review-workspace` "Review map". The last three are wording: confirm the code already follows them (`AskControl.tsx`, `TellExamine.tsx`, `examine-trigger.service.ts:133-139`). BI-028's "Lane occupancy outside the subscription" is a deferred row (design).
- Readers, searched on 2026-12-23 by table, column, field and type name (`processing_dependency`, `processingDependencies`, `research_receipt`, the three drain tables, `processing_lane`, `processingLanes`, `attempt_id) ON processing_lane`, `heldLaneJob`, `lane_occupied`, `occupies_lane`), and the action for each:

  | Kind | Hits | Action |
  | ---- | ---- | ------ |
  | Source | `processing/attempts/attempt-state.repository.ts:284-293` (dispatch join); `processing/lanes.repository.ts:21-27` (lock); `processing/read.service.ts:453-545` (`heldLaneJob`, `lane_occupied`); `header/work.service.ts:78`; `header/active-sessions.repository.ts`, `agents/session/session-list.repository.ts:124,152,184` (lane joins); `processing/lanes.repository.ts:6-13` (`selectActorLanes`, read by `read.service.ts:71`) | Remove the join, `heldLaneJob`, `selectActorLanes`, the lane joins and the field; keep `insertLane`, the lock, and `occupies_lane` from `agent_slot` |
  | Schema, grants, ownership | `processing/schema.ts:90,96-99`; `processing/grants.ts:43,76-77,131-136,139-144,148,200,208`; `operations/grants.ts:30-31`; `table-ownership.json:19,25,31,208,217` | Remove each dropped table and column; replace the lane grant as above. No `ifRelation` block names a dropped table, and no foreign key references one |
  | Tooling and docs | `tooling/dev/wipe-batches.cjs:43`; `tooling/deployment/credentials.md:112`; `processing/ARCHITECTURE.md`; `intake-server/observations.md`; `agents/ARCHITECTURE.md`, `frontend/ARCHITECTURE.md`, `tooling/deployment/README.md` (wording) | Remove the fence from `KEPT_TABLES`; update each doc |
  | Contracts | `contracts/src/header.ts:237`, `processing.ts:1186`, generated `api.d.ts` and `openapi.json`; tests `header.contract.test.ts`, `client-processing.integration.test.ts` | Remove `lane_occupied`; regenerate; update tests |
  | Frontend | `header/workSummary.ts:289`, `components/masthead/ActivityPopover.tsx:128,175`; fixtures `SettingsProof.tsx`, `ChangesProof.tsx`, `HeaderStatusProof.tsx:140,229,356,422`; test support `test/app-feature.tsx`, `test/request-targets-api.ts`; tests `ActivityPopover.test.tsx`, `HeaderStatus.test.tsx`, `Settings.test.tsx`, `openBatch.test.ts`, `workSummary.test.ts`, `App.restore-boundary.feature.test.tsx`, `ProcessingShell.feature.test.tsx` | Read slot occupancy (`occupies_lane`) only; drop the field from fixtures, support and tests |
  | Server tests | `routes.start.integration.test.ts:159`, `tests/processing/stable-identity.integration.test.ts:38` (assert no dependency rows); `header/header-work.integration.test.ts`, `header/routes.integration.test.ts` (`lane_occupied`) | Drop the dependency assertions and the field. No test writes a lane row directly |
  | Unchanged | `occupies_lane` readers: `contracts/src/agents.ts`, `sessions.service.ts`, `active-sessions.service.ts`, `header/observations.ts`, `workSegments.ts`, `AgentSessionCell.tsx` and their tests | Keep; their value now comes only from slots, which the RED test pins |


- Prerequisites: none.
- Acceptance: the five deltas; the migration applies, and fails on a retained reference to a deleted profile or a removed stage; `occupies_lane` is true only for a slot; Start, Cancel and Start fresh still serialise per actor under the restricted API and worker roles.
- TDD approach: RED: a masthead feature test where a session of another target holds a slot and the batch reads "no agents working" fails while `lane_occupied` is read; a migration test expecting the tables gone fails. A restricted-role integration test of Start, Cancel and Start fresh guards the lock grant (it passes before and after).
- Verification: common gates; `processing/attempts` and `header` integration files; the restricted-role lock test; `ProcessingShell.feature.test.tsx` (`workflow-status`); `routes.start.integration.test.ts` (`processing-start`).
- Risks and decisions: a retained dev database referencing a retired profile is refused until wiped (design D6).

- [ ] 2.1 Re-run the search; confirm no writer of each dropped table, column and value, and that the three wording deltas match the code.
- [ ] 2.2 RED: masthead and migration regressions; the restricted-role lock test.
- [ ] 2.3 Migration: drop tables, column and grants; replace the lane grant and add its trigger; narrow both CHECKs; delete the retired profile rows (D6).
- [ ] 2.4 Remove the reads, the contract field and every reader in the table above; update `wipe-batches.cjs` and `table-ownership.json`.
- [ ] 2.5 Delete the test-only version tests, keeping the required refusals.
- [ ] 2.6 Remove the `batches` fallback.
- [ ] 2.7 Update the docs; run the common gates and the named files.

## 3. Outdated evidence format and lane offer by rule

- PR delivery: PR-C.
- Outcome: the `legacy` evidence format is refused; an earlier `bench-lane/` offer is reported outdated by the family rule, with no version constant.
- Scope and approach: release preparation and guest staging accept only `current`, keeping the format header; `lane-offers.ts` drops `LEGACY_OFFER` and `outdatedOfferRoute` in favour of a `bench-lane` family in `guest-services.ts` that still returns the offer's route. `noteOutdatedLane` and the greeting-without-lane refusal stay (design D5). Deltas: "Configurable VM evidence delivery", "Tool workers negotiate evidence release confirmation", "Guest-staged evidence matches the delivered image".
- Readers, searched on 2026-12-23 (`legacy` near evidence, format and preview; `evidenceFormat`; `LEGACY_OFFER`; `outdatedOfferRoute`; `bench-lane/1`), and the action for each:

  | Kind | Hits | Action |
  | ---- | ---- | ------ |
  | Source | `agents/tools/server.ts:310` (the only sender, `current`); `coordinator.ts:1637` (passes the header on); `evidence/evidence-release.ts:41`; `evidence/stage-evidence.ts:49`; `mcp-proxy.ts:80,152-158` (passes the format on); `lane-offers.ts:25,45-46`; `coordinator.ts:32,1092` | Accept only `current` at both checks; replace the offer constant and its caller with the family rule |
  | Tests | `shared-vm-policy.functional.test.ts:173-216` (a `legacy` preview succeeds); `shared-vm-evidence.functional.test.ts:134-250` (`legacy` staging cases); `guest-services.test.ts:33`; `shared-vm-startup.test.ts:9,46,56-57`; `shared-vm-lanes.functional.test.ts:1067` and `shared-vm-credential-command.functional.test.ts:354` (send a `bench-lane/1` offer) | Rewrite the first two to expect refusal; keep the offer tests as inputs to the family rule |
  | Docs | `agents/worker.md:48`, `tooling/deployment/dispatch.md:54` | Describe the rule, not `bench-lane/1` |
  | SQL, grants, frontend, tooling | None | — |
- Prerequisites: PR-A merged.
- Acceptance: the three deltas; an earlier lane offer still reports the route outdated; a current offer is admitted.
- TDD approach: RED: `shared-vm-policy.functional.test.ts`'s paired-bridge case rewritten to expect a `legacy` preview refused, and a guest staging test that a `legacy` envelope is refused before exposure; both fail today. GREEN: remove the legacy path.
- Verification: common gates; `guest-services.test.ts`, `shared-vm-startup.test.ts`, `shared-vm-policy.functional.test.ts`, `shared-vm-evidence.functional.test.ts`, `shared-vm-lanes.functional.test.ts`, `shared-vm-deliveries.functional.test.ts`, `shared-vm-tool-images.functional.test.ts` (`agent-turn`, `agent-web-tools`); `pnpm test:deployment:smoke`.
- Risks and decisions: only a tool server older than the coordinator could send `legacy`, and the two ship together (design D5).

- [ ] 3.1 Re-run the search; confirm the tool server is the only sender of the format and sends `current` (`agents/tools/server.ts:310`).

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
- Scope and approach: Processing › Inventory and its drawer, `Batch.tsx`/routing for the step, the Records Locations ask box, the header stage rows, the retained-proposal display in review records, and frontend fixtures naming `native-agent/2` or `/5`–`/6` proposals. Contracts keep the types until PR-G. The Inventory model picker in Settings stays until PR-O (design D9). Deltas: "Stage rows in workflow details", "Locations view", "Second tab row", "Processing overview", "The brief on the session page", REMOVED "Inventory step page" and "Inventory session drawer".
- Prerequisites: BI-077 PR-D merged (no configuration seals `/6`; the dev batches are wiped).
- Acceptance: the seven deltas; an old `/processing/inventory` link lands on the batch's default step.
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
- Acceptance: no plain provider lane can be offered or admitted; every VM functional file passes on the tool route. The synthetic bridge's `none none plain` lane stays (BI-077 D6; `coordinator.ts:1822`, `relay.mjs:373`).
- Spec rows: the BI-040, BI-029 and BI-034 rows on the plain route in the design's "Deferred spec deltas".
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
  - Migration: delete the two profiles' rows and stage instructions; narrow `processing_job_stage_check` (no `inventory`) and the profile CHECK; raise, naming the wipe, if any retained input or proposal has a removed version (design D6: a `/6` input under `synthetic-session/1` is not caught by a foreign key).
  - Docs: `processing/ARCHITECTURE.md`, `agents/stages.md`, `processing-coordination` Purpose recheck after BI-077 PR-Z.
  - Deltas: "Structured catalogue proposals" (REMOVED), "Successors start on a stable identity", "Superseded values invalidate relying proposals immediately", "Evidence removal and restore notices", "Stage sessions get only live groups' instructions", "Processing start command", "Approval checks the latest search", "Validation searches are preparation reads", "Confirmed images and gap fills become effects". The first task checks the two stage-pipeline rewrites against what consumes a `/7` proposal (`currentness.service.ts`).
  - Known issues: recheck #386, #411, #412 and #1043 on `/7`; `Fixes #n` for each whose only path was `/6`, removing its `TODO(#n)` (`handlers.service.ts:1686`, `synthetic-lead.ts:1504`, `claim-gate.service.ts:46`); recheck #393, #394, #410 and #506 and update their issues.
- Prerequisites: PR-E and PR-F merged.
- Acceptance: the nine deltas; a start naming `inventory` is refused; the migration fails on a retained `/6` input or proposal and on an `inventory` job.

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
- Scope and approach: `review/model.ts` (`lotFactsVersion` and the lot facts at `:474-494`, the part facts at `:453-462`, `retain`'s optional wrap at `:298-347`, `manual-selection` at `:690-707`), `media/inputs.service.ts:243-255`, `media/input-manifest.ts:39`, `processing/model.ts:288-293` (drop the version test, keep the destination test), `contracts/src/media.ts` (`MediaInputManifestV1`, `MediaInputManifestV2` and the union). The field list per document, and the two fields whose absence stays meaningful (`locationDraft`, read by presence in `review/runs.service.ts:59-66`), are in design D2.
- Readers, searched on 2026-12-23 (`manual-lot-review`, `manual-part-review`, `manual-subject-review`, `manual-selection/`, `media-inputs/`, `MediaInputManifest`, `dependency_bytes`, `lotFactsVersion`, and presence tests on the fact fields), and the action for each:

  | Kind | Hits | Action |
  | ---- | ---- | ------ |
  | Producers | `review/model.ts` (facts, `retain`, selection); `media/inputs.service.ts:243-255`; `contracts/src/media.ts` | One version each (D2) |
  | Readers by content | `review/runs.service.ts:59-66,222` (`usesLocationDraft`: unwraps `facts`, tests `locationDraft` by presence); `media/input-manifest.ts:39`; `processing/model.ts:288-293` | Keep `locationDraft` optional; read `context` unconditionally; drop the version test |
  | Readers by bytes | `approve-preparation.service.ts:152`, `authority.service.ts:149-150`, `manual.service.ts:282`, `runs.service.ts:83,218,258-263`, `preparations.repository.ts`, `reviews.repository.ts` | Unchanged: they compare bytes and digests, whatever the version |
  | Tests | `tests/processing/stage-preparation.functional.test.ts:1574-1581,1598-1601,1660-1665` (parse unwrapped lot facts and expect `/1`, `/2` or `/3`); `review/model.operator-review.test.ts:122-129` (expects `/1` bytes kept); `processing/model.session-capture-fields.test.ts`, `processing-model.test.ts`, `session-input.lead-manifest.test.ts`, `session-input.lot-manifest.test.ts`, `contracts/src/media.group-context.contract.test.ts` (manifest versions) | Rewrite to the wrapped `/3` subject and the kept versions |
  | Test support | `tests/support/processing-input.ts:59,79`, `agents/tools/stage-outputs.test.ts:33`, `processing/jobs/job-state.service.currency.test.ts:18` (build `media-inputs/1`) | Build `media-inputs/3` |
  | Raw inserts | `match-gate.service.identity-work.integration.test.ts:131`, `match-validation.integration.test.ts:900`, `match.integration.test.ts:770` | Unchanged: they insert opaque bytes |
  | Docs | `intake-server/ARCHITECTURE.md:118`, `capture/README.md:44,76`, `processing/ARCHITECTURE.md:40,74` | Describe one version per document |
  | SQL, grants, foreign keys, frontend | None | — |
- Prerequisites: none.
- Acceptance: one version per document; a `/3` manifest with a Part attachment is still refused with `unsupported_processing_input`; only lots that use a new-location draft get one at apply.
- TDD approach: RED: document-bytes tests for each absent part, and a selected media input with no relevant context written as `/3` with empty context (D4); both fail today. The Part-attachment refusal test exists (`model.session-capture-fields.test.ts:73-115`) and must keep passing. GREEN: remove the forks.
- Verification: common gates; `operator-review.integration.test.ts`, `manual.functional.test.ts`, `stage-preparation.functional.test.ts`, `routes.preparation-tree.integration.test.ts` (`review-lots-records`, `approval-prepare`, `review-dismiss-warning`).
- Risks and decisions: a newest schema that cannot express an empty part is bumped instead (D2). The wipe is a manual prerequisite: nothing refuses an older document at startup (D6).

- [ ] 8.1 Re-run the reader search above and the presence search (D2); confirm each newest version admits every case.

- [ ] 8.2 RED: document-bytes and Part-attachment regressions.
- [ ] 8.3 Remove the forks and the older media-input schemas; regenerate contracts.
- [ ] 8.4 Run the common gates and the named files.

## 9. Capture snapshot fields

- PR delivery: PR-I.
- Outcome: the Capture snapshot always writes its fields (design D2), and `capture/README.md` drops the "legacy bytes" rule.
- Scope and approach: `capture/capture.service.ts:189-280`, `contracts/src/capture.ts` optional fields that become required, `capture/README.md:38,71`. Part `location` stays optional: its absence means no assignment, and Processing's input subject reuses the Part schema without it (design D2).
- Prerequisites: #1138 merged.
- Acceptance: every snapshot field is present; review and Processing digests are stable for the same capture.
- TDD approach: RED: a snapshot test expecting each field on an empty batch fails. GREEN: always write.
- Verification: common gates; `capture.integration.test.ts`, `capture-settings.integration.test.ts` (`capture-create-batch`, `capture-edit-lots`); frontend checks if the contract tightens.
- Risks and decisions: snapshot size grows slightly; the capacity check (`:285`) still applies.

- [ ] 9.1 Re-run the search; list each omitted field and its readers.
- [ ] 9.2 RED: snapshot regression.
- [ ] 9.3 Always write the fields; tighten the contract; update the README.
- [ ] 9.4 Run the common gates and the named files.

## 10. Pre-intent capture change kinds (and the batch context, if Q8 chooses derivation)

- PR delivery: PR-J.
- Outcome: the pre-intent `settings` and `defaults` change kinds go if nothing needs them. The batch-level `capture_context` row and its dual write stay unless Mitch chooses derivation (Q8, design D7).
- Scope and approach: task 10.2. If Q8 chooses derivation, PR-J also adds a Capture read that rebuilds the batch context, with record IDs, versions and attribution, from the settings-intent history, moves the readers (`processing/model.ts:228`, `brief/brief.service.ts:365`, `match/search.service.ts:549-555`, `review/model.ts:453,472`, `capture/operator-commands.service.ts:117-122,161-162`) and stops the write (`settings-intent.service.ts:305-327`); tasks for that are added when Mitch decides.
- Prerequisites: PR-I merged; Q8 answered.
- Acceptance: no test or support sends the two kinds, or `notes.md` names the field that keeps them.
- TDD approach: RED: a capture test that the `settings` kind is refused as an unknown change kind fails today. GREEN: move callers to `batch_settings`, remove the kinds.
- Verification: common gates; `capture-settings.integration.test.ts`, `batch-settings-journey.functional.test.ts` (`capture-create-batch`).
- Risks and decisions: Q8.

- [ ] 10.1 Re-run the search for both kinds and their callers.
- [ ] 10.2 The `settings` and `defaults` capture change kinds (`contracts/src/capture.ts:99,113`) and their `settings_intent_superseded` refusal (`capture/capture.service.ts:588-595`) serve clients from before the settings intent; no client sends them now, only tests and `tests/support/manual.ts`. If `batch_settings` covers every field they write, move those callers to it and remove both kinds and the refusal; otherwise record in `notes.md` which field keeps them.
- [ ] 10.3 Run the common gates and the named files.

## 11. Effects cutover, activation and pre-0065 readers

- PR delivery: PR-K.
- Outcome: no cutover, switch, run-retirement, activation, retained-deployment or bind code; the target claim grants no longer depend on the cutover table.
- Scope and approach: `execution/cutover-policy.service.ts`, `cutover.service.ts`, `cutover-bind.service.ts`, `cutover.repository.ts`, `review/cutover.service.ts`, `operations/effects-activation.service.ts` and `-main.ts`, `operations/retained-apply*.ts`, `activation-lock.repository.ts`, `dev/retained-grants.ts`, the pre-0065 paths in `review/runner/runner-config.ts` and `deployments.repository.ts`, their tests and support, `execution/cutover.md` and the architecture sections that cite it, `tooling/deployment/host-apply.compose.yaml`, `release.md` and `credentials.md` entries. Migration: drop `executor_run_retirement` and `executor_effects_switch`, then `executor_effects_cutover`, then `executor_retained_deployment`; before that, move the `executor_target_claim` grants out of the `ifRelation: 'executor_effects_cutover'` blocks (`execution/grants.ts:131-146`). The deployment uniqueness change is PR-L's (design D8). Delta: "Apply single physical writer", once 11.1 decides the read-only verification entry (`verification-entry.service.ts:120`).
- Prerequisites: BI-042 PR-Z merged, so its `apply-execution` delta, which keeps the `/2`→`/3` switch scenarios, has synced (design D8).
- Acceptance: designation, ownership and an apply pass under the restricted roles with the cutover tables gone; the remaining apply flows pass.
- TDD approach: RED: a restricted-role test of designation and claim reads with the cutover table dropped fails while the grants are conditional. GREEN: move the grants, then migrate and remove.
- Verification: common gates; `manual.functional.test.ts`, `manual-runner.functional.test.ts` (`apply-run`, `apply-cancel-recover`, `target-protection`), `operations.functional.test.ts` (`operations-maintenance`).
- Risks and decisions: the apply-execution scenarios about the `/2`→`/3` switch are deferred deltas (BI-042, BI-043).

- [ ] 11.1 Re-run the search; confirm BI-042 has synced and list what it left. Separate the `/2`→`/3` effects activation from the external activation gate ("Apply external activation gate"), which stays, and keep any helper the gate still reads.
- [ ] 11.2 RED: restricted-role designation and claim regression; move the claim grants.
- [ ] 11.3 Remove the machinery, readers, tests and docs; migration in the drop order above; write the "Apply single physical writer" delta.
- [ ] 11.4 Run the common gates and the named files.

## 12. Effects plans before `/4`

- PR delivery: PR-L.
- Outcome: only effects plan `/4` and later remain; fixtures default to `/4`.
- Scope and approach: `EFFECTS_VERSIONS`, the `fourth`, `stage` and `records` flags and their branches (`effects-plan.ts`, `apply.service.ts`, `authority.service.ts`), `effects-capability.ts`, `contracts/src/manual.ts`, `bench-stock-plan/1` (`execution/plan.ts` and about 15 readers), `bench-media-plan/1`, `owned-fake-stock/1`, `owned-fake-media/1` (with its `pnpm dev` profile field: `dev/state.ts:259`, `review/runner/runner-config.ts:117-120,164`, `runner-main.ts:30`, `inventory/transport.ts:38`; design D8), keeping the `/3`-named stage-effects code `/4` runs through (`stage-effects-plan.ts`, `stage-effects-scope.ts`), `preparation-tree.ts`, `IMPORT_REFERENCE_PLANS` in `RoundOutcome.tsx`, frontend fixtures; `manualFixture` defaults to `/4` and its ~194 callers drop the old options. Migration: delete retired deployments (D6), narrow `executor_deployment.capability`, raise if a target or origin still has two deployments, then replace `0065`'s four partial unique indexes with one per target and one per origin. Delta: `approval-preparation` "Parameter fills create or update" once BI-042 has synced (it names `owned-fake-effects/3`).
- Prerequisites: PR-K merged.
- Acceptance: a plan or deployment before `/4` is refused; a second deployment for a target is refused; every apply flow passes on `/4`.

- TDD approach: RED: decoding a `bench-effects-plan/3` is refused (fails today). GREEN: remove; move fixtures, keeping each test's assertion.
- Verification: common gates; `manual.functional.test.ts`, `manual-runner.functional.test.ts`, `stage-preparation.functional.test.ts`, `record-effects.functional.test.ts`, `routes.preparation-tree.integration.test.ts` (`approval-prepare`, `apply-run`, `apply-attachments`, `apply-cancel-recover`, `target-protection`).
- Risks and decisions: a developer's earlier mock namespace is refused and replaced with a fresh one (design D8). The main spec trails the code until BI-043 syncs (Q5, accepted). PR-L writes the `changes-commit` "Added" delta, which is free once BI-042 has synced.

- [ ] 12.1 Re-run the search; confirm `/4` sends every attachment without `owned-fake-media/1` (`apply.service.ts:85-88`, `runner-config.ts:125`), and list the stage-effects code `/4` shares with `/3`.
- [ ] 12.2 RED: old-plan refusal regression.
- [ ] 12.3 Move `manualFixture` and its callers to `/4`; run the affected files.
- [ ] 12.4 Remove the versions, plans and capabilities; migration with the duplicate check and the new indexes; regenerate contracts; write the "Parameter fills create or update" delta.
- [ ] 12.5 Run the common gates and the named files.

## 13. Unproduced crop recipe

- PR delivery: PR-M.
- Outcome: `documentary-crop/1` is gone. `bench-intake-view/1` stays: it is the current recipe for question figures (design D10, proposal non-goals).
- Scope and approach: `contracts/src/media.ts` (`LegacyMediaRecipe` and its place in `MediaRecipe` and `MediaDerivedRecipe`), `contracts/src/media-geometry.ts` (`requireMediaRecipeBounds`'s axis-aligned branch), `media-decoder/src/decode.ts:387-395` (the extract-and-rotate path), `media-decoder/README.md`, `contracts/generated/api.d.ts` (regenerated), and the tests that build the recipe: `contracts/src/media-geometry.contract.test.ts`, `media-decoder/src/decode.renditions.test.ts`, and `intake-server/src/media/` `decoder-runner.functional.test.ts`, `media-removal.integration.test.ts`, `media.functional.test.ts` and `media-backfill.functional.test.ts`. Move those tests that need any crop to `documentary-rotated-region/1` with the same geometry. The quarter-turn rendition case in `decode.renditions.test.ts:132-151` keeps its expectations (400 × 500 output, 256 × 320 thumbnail) with an equivalent 90° rotated region.
- Readers, searched on 2026-12-23 (`documentary-crop/1`, `LegacyMediaRecipe`, the axis-aligned bounds branch), and the action for each: source `contracts/src/media.ts:97-110,134,269`, `contracts/src/media-geometry.ts` (bounds), `media-decoder/src/decode.ts:387-395` (remove); generated `api.d.ts` and `openapi.json` (regenerate); tests listed above (move); `media-decoder/README.md:16` (reword). SQL, grants, foreign keys, frontend and tooling: none; no migration names the recipe.
- Prerequisites: none.
- Acceptance: a `derive` naming `documentary-crop/1` is refused by the contract, and the decoder refuses it as input; the quarter-turn rendition sizes are unchanged.
- TDD approach: RED: a contract test that `MediaRecipe` rejects `documentary-crop/1` fails today. GREEN: remove.
- Verification: common gates; media-decoder tests per `media-decoder/TESTING.md`; contracts tests; `media.functional.test.ts` (`capture-media-pipeline`).
- Risks and decisions: none known. On 2026-12-22 no source outside tests produces the recipe.

- [ ] 13.1 Re-run the search for `documentary-crop/1` and `LegacyMediaRecipe`; confirm no producer outside tests.
- [ ] 13.2 RED: contract refusal regression.
- [ ] 13.3 Remove the recipe, its decoder path and its bounds branch; move the tests; regenerate contracts.
- [ ] 13.4 Run the common gates and the named files.

## 14. Operator rotated crops as `bench-intake-view/2` (only if Q2 stands)

- PR delivery: PR-N, which starts only after Mitch answers Q7. If he chooses Option A, task 14.1 records that and the remaining boxes are checked as not needed with that reason, and the `capture-media` delta is removed in the same commit.
- Outcome (Option B, design D10): the crop dialog saves `bench-intake-view/2` recipes with any rotation, drawing only frames `/2` can hold; `documentary-rotated-region/1`, `RotatedMediaRecipe`, `rotatedMediaRegion` and `decodeRotatedRegion` are gone.
- Scope and approach: as D10 Option B: `MediaLitViewGeometry` with a signed origin and the (−45°, 45°] angle; the dialog snaps the frame to whole pixels on the page; `derive` refuses an operator `/2` recipe whose window leaves the page; the decoder derives `/2` through `deriveLitCrop`. The first task re-runs the reader search for both recipes, including every agent `/2` path, before choosing files.
- Prerequisites: PR-M merged; Q7 answered.
- Acceptance: the delta's scenarios; both round-1 counter-examples (a 100 × 10 selection centred at (40, 50) at 44° on a 100 × 100 page, and a 50 × 10 selection centred at x = 75.8 at 30°) save and reopen to the frame the dialog showed; Images `/2` crops and their corner guard behave as before.
- TDD approach: RED: the two counter-examples as dialog tests; a conversion test that every angle gives one (q, s) pair and round-trips; a parity test at 0°, 7°, 44°, 90°, 130° and 300°; a `derive` test refusing an operator window off the page. GREEN: switch the producer, then remove the old recipe.
- Verification: common gates; decoder tests (`lit-crop.lit-view.test.ts`, `view.test.ts`, `decode.renditions.test.ts`), contracts geometry tests, crop dialog and crop-model tests, `media.functional.test.ts` (`capture-media-pipeline`).
- Risks and decisions: up to half a pixel of centre and size, shown before saving. #1121 regroups frontend components; whichever lands second rebases.

- [ ] 14.1 Record Mitch's answer to Q7; re-run the reader search for both recipes and every `/2` producer, including agent paths.
- [ ] 14.2 RED: counter-example, conversion, parity and refusal tests.
- [ ] 14.3 Contract, geometry, server and decoder changes; regenerate contracts.
- [ ] 14.4 Crop dialog snaps, saves and reopens `/2`.
- [ ] 14.5 Remove the old recipe and its code; update docs; run the common gates and the named files.

## 15. Read levels and older-server fallbacks

- PR delivery: PR-O.
- Outcome: no read-level negotiation; the fields it withheld are required; the frontend has no older-server fallback; no Inventory model selection. The `legacy` server mode and the history handling it tests stay (Mitch, 2026-12-22; design D9).
- Scope and approach: `intake-server/src/api/read-level.ts` and its callers (`attention/routes.ts`, `processing/routes.ts`, `agents/routes.ts`, `header/routes.ts`), `READ_LEVEL` and `READ_LEVEL_HEADER` in `contracts/src/client-level.ts`, the fields it strips, and `settings_revision`, `paused`, `attempt_id` and `seq` after confirming each is always sent; `frontend/src/agents/model-catalog.ts:199-201`, `processing/continuation.ts:55-61`, `processing/session-history.ts:457-464` (which `ProcessingJobCard.tsx` reads). Docs: `agents/catalogue.md`, `agents/diagnostics.md`. Not touched: `CLIENT_LEVEL`, `HISTORY_HEADER`, `UPDATE_REQUIRED_HEADER`, `api/client-level.ts`, the frontend's history-less fallback and `update_required` latch, and `legacyReply` in `frontend/src/test/app-feature.tsx`. Only fields absent because of an older server or a read level become required; optional literal-`true` flags stay optional (design D9). The Inventory model selection goes: `AGENT_SETTINGS_STAGES`, `StepModels.tsx`, and a migration stripping `inventory` from stored `stage_selections`. Deltas: BI-032's "A build that doesn't read continuations" and "The server works out how each session continues" ("or Inventory"), and BI-040's "A tab left open across the update" and "Agent settings section", once both changes have synced.
- Prerequisites: BI-032 and BI-040 synced.
- Acceptance: every read returns the fields; a saved Inventory selection is gone after the migration and every other selection is unchanged; the `server.legacy` tests in `App.bootstrap.feature.test.tsx`, `App.restore-handoff.feature.test.tsx` and `App.restore-boundary.feature.test.tsx` pass unchanged.
- TDD approach: RED: a contract test that each field is required fails today.
- Verification: common gates; the three feature files above (`access-bootstrap`), `live.integration.test.ts` (`live-updates`).
- Risks and decisions: a tab rolled back to a server older than these fields fails validation on Processing, sessions, agents and Match reads (design D9, accepted with Q3).

- [ ] 15.1 Re-run the search; confirm both syncs and that none of the fields is on a health, bootstrap or Capture read.
- [ ] 15.2 RED: required-field contract tests; a settings migration test with an `inventory` selection saved.
- [ ] 15.3 Remove the negotiation, fallbacks and Inventory selection; write the four deltas; regenerate contracts.
- [ ] 15.4 Run the common gates and the named files, including the three `legacy`-mode feature files unchanged.

## 16. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.
- Outcome: delta specs, including every deferred delta, are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.
- Prerequisites: every other task is complete and every other PR bundle has merged.
- Verification: `pnpm openspec:overlap --change bi-011-remove-unused-legacy-code`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 16.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).
- [ ] 16.2 Resolve every row of the design's "Deferred spec deltas": add the delta if its holder has synced and the text remains; record that the holder removed it; or, if the holder is still active, add a one-line cross-reference to its `notes.md` that it takes the edit over before its sync. Keep a table in `notes.md` with one line per row and its resolution. Only BI-043's accepted lag may stay open; any other row without a resolution blocks PR-Z.

- [ ] 16.3 Run `pnpm openspec:overlap --change bi-011-remove-unused-legacy-code`, then sync the delta specs into the main specs.
- [ ] 16.4 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
