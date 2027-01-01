# Implementation and delivery tasks

## Plan context

- Change name: `bi-069-remove-retired-processing-paths` (appears in every delivering branch and commit/PR subject).
- Linked items: [BI-069](https://github.com/MitchReyno/InvenTree-Importer/blob/40142e3c56c71979c13ca30a4faa0a2cd71f01b1/docs/PLANNED_FUNCTIONALITY.md). Takes three leftovers over from [BI-011](https://github.com/MitchReyno/InvenTree-Importer/blob/40142e3c56c71979c13ca30a4faa0a2cd71f01b1/docs/PLANNED_FUNCTIONALITY.md).
- Artifacts: [proposal.md](proposal.md), [design.md](design.md) and the delta specs under [specs/](specs/).
- Reuse decision: delete repository code in dependency order; no dependency is added.

Every task reads the code guidelines `AGENTS.md` names before its first edit. File and line references are from `main` at `6fa8e251e`; each task's first step confirms them. No task removes database rows; each PR body names the rows that stop loading and points to `pnpm dev:wipe-batches`.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type                          | Outcome                                                                                                                 | Prerequisites                        |
| ---- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| 1    | Tests                         | Tests and fixtures that are not about one-shot processing run on a session profile; a session start-command test exists | None                                 |
| 2    | Launcher                      | `pnpm dev` cannot select a one-shot run                                                                                 | 1                                    |
| 3    | Server deletion               | One-shot server code, its tests and the research broker are gone                                                        | 2                                    |
| 4    | Contracts and frontend        | Removed schema versions and their UI are gone; kept versions stand alone                                                | 3                                    |
| 5    | Docs                          | Architecture and development docs describe sessions only                                                                | 4                                    |
| 6    | Server and frontend leftovers | Read paths for shapes nothing writes are gone                                                                           | 4                                    |
| 7    | BI-011 leftovers              | The three credential, status and catalogue leftovers are gone                                                           | None                                 |
| 8    | Retained-deployment readers   | Pre-0065 readers are gone, or handed to BI-011                                                                          | BI-042 has no open work on the files |
| 9    | Drain removal                 | The `/3` drain and the `/2` and `/3` profiles are gone                                                                  | 3                                    |
| 10   | Sync and archive              | Specs synced and change archived                                                                                        | Every other PR merged                |

## PR delivery map

| Bundle | Outcome and included work                                                                                                 | Task/checklist coverage | Why this boundary is sensible                                                             | Prerequisites and merge order | Base, branch and subject                                                                                                                                                                  | Verification and merge gates                                                                                                |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | Tests off the one-shot fixture default                                                                                    | Task 1                  | Test-only, so a failure is never a deleted dependency                                     | None                          | Base `main`; branch `test/remove-retired-processing-paths-session-fixtures`; subject `test(remove-retired-processing-paths): run shared fixtures on a session profile`                    | `pnpm test`, changed PG and process files singly, `pnpm test:obligations`, review, CI green                                 |
| PR-B   | Sessions switch removed from the launcher                                                                                 | Task 2                  | The launcher's behaviour change, kept small                                               | PR-A                          | Base `main`; branch `feat/remove-retired-processing-paths-launcher`; subject `feat(remove-retired-processing-paths)!: sessions are the only processing mode`                              | `pnpm test:dev`, `pnpm test`, `dev-stack.functional.serial` singly, review, CI green                                        |
| PR-C   | One-shot server code and tests deleted; one-shot profile IDs refused                                                      | Task 3                  | The server refusal lands with the deletion of the tests that still start one-shot workers | PR-B                          | Base `main`; branch `refactor/remove-retired-processing-paths-server`; subject `refactor(remove-retired-processing-paths): delete the one-shot runner and research broker`                | `pnpm test`, `pnpm lint:unused`, `pnpm test:obligations`, `pnpm lint:tests`, review, CI green                               |
| PR-D   | Old contract versions and their UI deleted                                                                                | Task 4                  | Client and server change one contract together                                            | PR-C                          | Base `main`; branch `refactor/remove-retired-processing-paths-contracts`; subject `refactor(remove-retired-processing-paths)!: delete superseded processing contracts`                    | Contracts `check:generated`, frontend typecheck, lint, tests and build, `pnpm test`, review, CI green                       |
| PR-E   | Docs describe sessions only                                                                                               | Task 5                  | Docs follow the code they describe, in one pass                                           | PR-D                          | Base `main`; branch `docs/remove-retired-processing-paths-docs`; subject `docs(remove-retired-processing-paths): describe sessions as the only mode`                                      | `pnpm lint:markdown`, search check, review                                                                                  |
| PR-F   | Leftover read paths deleted                                                                                               | Task 6                  | Independent of the pipeline; shares only the question contracts with PR-D                 | PR-D                          | Base `main`; branch `refactor/remove-retired-processing-paths-leftovers`; subject `refactor(remove-retired-processing-paths): delete read paths nothing writes`                           | `pnpm test`, frontend checks, `pnpm lint:unused`, review, CI green                                                          |
| PR-G   | BI-011's three leftovers deleted                                                                                          | Task 7                  | The only PR with a migration and a provider-status contract change                        | None; any order               | Base `main`; branch `refactor/remove-retired-processing-paths-agent-leftovers`; subject `refactor(remove-retired-processing-paths): delete unused credential, status and catalogue paths` | `pnpm test`, catalogue and credential PG files singly, review, CI green                                                     |
| PR-H   | Pre-0065 retained-deployment readers deleted                                                                              | Task 8                  | Sits beside BI-042's files, so it can be dropped without touching the rest                | BI-042 check in 8.1           | Base `main`; branch `refactor/remove-retired-processing-paths-retained-readers`; subject `refactor(remove-retired-processing-paths): delete pre-0065 deployment readers`                  | `pnpm test`, operations PG files singly, review, CI green                                                                   |
| PR-I   | Drain and the `/2` and `/3` profiles deleted                                                                              | Task 9                  | One feature with its own tests and launcher switch                                        | PR-C                          | Base `main`; branch `refactor/remove-retired-processing-paths-drain`; subject `refactor(remove-retired-processing-paths)!: delete the shared-vm-agent/3 cutover drain`                    | `pnpm test:dev`, `pnpm test`, effects activation files singly, review, CI green                                             |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | Task 10                 | Closes the change once all delivered work has merged                                      | Every other bundle merged     | Base `main`; branch `docs/remove-retired-processing-paths-archive`; subject `docs(remove-retired-processing-paths): sync specs and archive`                                               | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge |

## 1. Run shared fixtures on a session profile

- PR delivery: PR-A.

- Outcome: No test outside the one-shot files depends on a one-shot profile, and the `processing-start` flow has session evidence before its one-shot tests are deleted.

- Scope and approach: `intake-server/tests/support/processing.ts` (default profile at :40 and :175), `tests/support/manual-process.ts:46` (moved to `synthetic-session/1` on the bridge route, so the e2e server keeps the `/6` pipeline), and the files that use the default: `operator-retirement`, `drizzle-processing-bigint`, `header-work`, `session-questions`, `answered-questions`, `drizzle-domain`, `step-instructions`, `header-stage-counts`, `session-tools`, `evidence-observations`, `agent-settings`, `agent-effort`, `read.query-counts`, `batch-settings-journey`, `inbox.functional`, `batch-defaults`, `processing-suggestions.functional` and the functional suites on the e2e server. No file under `src/` that is not a test changes, apart from a `TODO` comment for a known issue the task finds.

- Prerequisites: None. If `bi-033-provision-grants-once` has an open PR on the two support files, rebase on it.

- Acceptance: `processingFixture()` with no profile gives `synthetic-session/1`. The one-shot test files still pass by naming their profile. A new integration test covers every scenario of the delta's "Processing start command" except "Removed stage name" (task 3): the `/6` route for two attempts queued at once, the retired lot, `inventory_waiting`, the missing channel secret and replay; the `/7` route for "Start under `/7`", "Match holds every selected lot" and "No stage the pipeline starts". It also covers the three re-queue scenarios of "Processing job and attempt identity". Every flow in `design.md`'s core-flow table with task 1 against it keeps its assertions, including the reference selection and creation assertions of `batch-settings-journey.functional.test.ts:216-227`. `processing-suggestions.functional.test.ts` is rewritten on the session route as `design.md` describes and remains a process test: an Examine estimate published through the session tools reaches the lot as an estimated quantity, stays a suggestion until the operator sets the quantity, and a lot the operator counted is left as it is. `batch-settings-journey.functional.test.ts` loses its one-shot estimate step and leaves the `capture-proposed-values` flow.

- TDD approach: change the default, run the affected files, and fix each failure as a test matter. The new start-command test is written against current behaviour and must pass without a source change; a failure is a finding for `notes.md`.

- Verification: `pnpm test`; each changed PostgreSQL or process file run singly; `pnpm test:obligations`; `pnpm lint:tests`. Flow tests: for `processing-start`, the new start-command integration test, with `intake-server/tests/agents/session-worker.functional.test.ts` for the process side; for every other flow that `design.md`'s core-flow table marks with task 1, each registered test in its row, run singly.

- Risks and decisions: a test that asserted one-shot behaviour through the default is rewritten or deleted, and listed in the PR body. No case of a registered flow test is deleted without a session case that keeps its guarantee, except the tag-suggestion cases, which have no session producer. The fixture's synthetic route default stays `bridge`, so the default session fixture runs `/6`; a file that needs `/7` sets the `local` route itself.

- [x] 1.1 Confirm the list of files that use the default fixture or the e2e server's pinned profile, by search, and run the core-flow search in `design.md` again. Record both searches and their matches in `notes.md`.

- [x] 1.2 Make the one-shot test files name their profile, then change the fixture default and the e2e server's profile to `synthetic-session/1`.

- [x] 1.3 Move each failing file to session behaviour, or delete the case with a reason.

- [x] 1.4 Add the session start-command integration test, and add it and `intake-server/tests/agents/session-worker.functional.test.ts` to the `processing-start` flow in `tooling/test-obligations/register.json`, so the flow keeps a process test when task 3 deletes its one-shot ones.

- [x] 1.5 Rewrite `processing-suggestions.functional.test.ts` on the session route, and take the one-shot estimate out of the journey test. Confirm by search that no session tool publishes tag suggestions or reads the Auto tags setting, and file the known issue for it with its Priority and Effort.

- [x] 1.6 Run the verification commands and record results for the PR body.

## 2. Remove the sessions switch from the launcher

- PR delivery: PR-B.

- Outcome: `pnpm dev` cannot select a one-shot run. The server still accepts a one-shot profile ID until task 3, because the one-shot tests start real workers with one.

- Scope and approach: `tooling/dev/settings.cjs:180-208`, `profile.cjs:17-21`, `dev.cjs` (:10, :399, :459-460, :596, the processing worker child), `supervisor-lock.cjs:18`, `environment.cjs:24`, `.env.example:83-84`; add `INTAKE_USE_AGENT_SESSIONS` to the retired names. Remove the `DEV_PROCESSING_READY` and native agent supervisor markers from `tooling/dev/line-redaction.cjs:10-19` and `tooling/dev/log-format.cjs:34`. Tests: `tooling/tests/dev-settings.test.cjs`, `dev-profile.test.cjs`, `dev-saved-logs.test.cjs`, `dev-stack.functional.serial.test.ts:60`.

- Prerequisites: Task 1.

- Acceptance: the `development-launcher` delta's "Processing switches select the profile" and "Switch values and retired names" scenarios, except the drain parts (task 9).

- TDD approach: RED with launcher tests for the retired name and the profile table without its sessions column. `dev-stack.functional.serial.test.ts`, the `dev-launcher` flow test, runs on the default session profile: it waits for the scripted Examine lead and checks the children the launcher started. Its prepare, approve and apply steps are out until #1049 is fixed.

- Verification: `pnpm test:dev`, `pnpm test`, `dev-stack.functional.serial.test.ts` singly.

- Risks and decisions: the drain switch and its table row stay until task 9. No rows stop loading in this PR.

- [x] 2.1 Confirm the launcher references by search.

- [x] 2.2 RED: launcher tests for the new table and the retired name.

- [x] 2.3 GREEN: remove the switch, the one-shot rows and the processing worker child.

- [x] 2.4 Update `docs/development.md`'s switch table and `.env.example` for this switch only.

- [x] 2.5 Run the verification commands.

## 3. Delete the one-shot server code and the research broker

- PR delivery: PR-C.

- Outcome: The one-shot runner, its envelopes, lineage, continuation, research broker and their tests no longer exist, and the server refuses a one-shot profile ID.

- Scope and approach: delete `processing/{runner.service,messages.service,authority.service,dependencies.service,continuations.service,research.service,research-sources.service,policy}.ts`, `agents/{worker-main,runner.service,prompt.service,result,providers/claude,policy}.ts` where one-turn only, `dev/{processing-main,synthetic-runner}.ts` and `research/` except what sessions import. Split `delivery.service.ts`; move `ResearchReapPendingError`; simplify `jobs.service.ts`, `job-queue.service.ts`, `job-state.service.ts:82-99`, `model.ts`, `questions/answers.service.ts:179-260`, `read.service.ts`, `brief/brief.service.ts:206`, `retained.service.ts:50-93`, `provenance.ts:54-100`, `media.service.ts:92`, `agents/profile.ts`, `agents/providers/codex.ts`, `processing/grants.ts`. Remove the occupied-lane startup check and `updateLaneAttempt`, and the lane lines of the operator reap check. `config.ts:148-157` accepts only `synthetic-session/1`, `native-agent/2`, `shared-vm-agent/1`, `/3` and `/4`; the `mediaProfileId` fallbacks go (`attempts.service.ts:83`, `job-queue.service.ts:65,113`, `job-state.service.ts:78,96`, `sessions.service.ts:51`), so a missing profile is a configuration error. `POST /processing` refuses `reading` and `identifying`. Remove the `agents:run` script from `intake-server/package.json`, and the two deleted worker files from the source list in `tooling/tests/dev-saved-logs.test.cjs:273-289`. Follow the reader rule in `design.md` for every deleted file. Delete the one-shot test files and support (`tests/support/workers/processing-worker.ts`, `processing-process.ts`, `research-input.ts`, `research-processing.ts`, the research and native-agent fixtures). Registers: `tooling/test-obligations/register.json` (entry point `worker-main.ts`, flows per `design.md`), `gaps.txt`, `intake-server/tests/placement.json`, `scripts/run-media-pg.cjs`, `tooling/tests/test-scripts.test.mjs`, `clock-rule.json`, `knip.json`, `tooling/unused-code/baseline.json`.

- Prerequisites: Task 2.

- Acceptance: the REMOVED requirements of `processing-coordination`, `research-broker` and `provider-runtime`; the MODIFIED "Provider bounded supervision and reap", confirming its session outcome mapping against `session-runner.service.ts` before the one-turn runner is deleted; the MODIFIED "Processing start command" scenario "Removed stage name"; the MODIFIED "Startup confirms held capacity before releasing it", "Unconfirmed held capacity keeps refusing", "Held capacity writes need the supervisor lock" and "Operator reap check". `intake-server/src`, `intake-server/tests` and `tooling/` name no one-shot profile ID or the `bench-research` queue, outside the places `design.md` allows. A sealed document with a deleted version fails as a typed, logged validation error.

- TDD approach: RED with a config test that a one-shot profile ID is refused and a start test that `reading` is refused. The deletion itself has no RED. Before deleting, add one test that opening an attempt whose input names an unknown schema version fails typed; it must pass before and after.

- Verification: `pnpm test`, `pnpm test:dev`, `pnpm lint:unused`, `pnpm test:obligations`, `pnpm lint:tests`, `pnpm typecheck`, the search check at its task 3 scope in `design.md`. Flow tests, run singly: `processing-start`: the start-command integration test from task 1 and `session-worker.functional.test.ts`; `agent-question-answer`: `session-worker.functional.test.ts` and `sessions.service.functional.test.ts`; `agent-cancel-recover`: `stale-slots.functional.test.ts` and `sessions.service.functional.test.ts`; `capture-proposed-values`: the two tests rewritten in task 1.

- Risks and decisions: `agents.functional` (`decodeNativeResult`) and `supervisor-fence.service.integration.test.ts:257` may be part one-shot; decide per case and record it. Confirm no client shows text keyed on `agent_default_required`. Check what a `/7` group claim does when the channel secret is missing, and file a known issue if it is not a clean, visible refusal. The PR body names the rows that stop loading (one-shot batches).

- [x] 3.1 Confirm the deletion and edit lists; for each shared file, list its session callers.

- [x] 3.2 Add the unknown-version test, and the RED config and start tests.

- [x] 3.3 Delete the one-shot files, then simplify the shared files until typecheck passes.

- [x] 3.4 Delete the one-shot tests and support, and update the registers, including the `processing-research` `retiredFlows` entry, the `research-broker` `specsWithoutFlow` entry and the new names of the `processing-start` and `capture-proposed-values` flows.

- [x] 3.5 Run the verification commands and the search check.

## 4. Delete superseded contracts and their UI

- PR delivery: PR-D.

- Outcome: `contracts` holds only the versions sessions use, and the frontend has no view for a removed one.

- Scope and approach: `contracts/src/processing.ts` (inputs `/1`-`/5`, commands `/1`-`/4`, envelopes and runners `/1`-`/4`, proposals `/1`-`/4`, the `processingSchemas` registry), `stage-input.ts`, `research.ts`, `OneTurnAgentSelection`, `NativeAgentResult`; regenerate `contracts/generated/`. Server read model: drop `sessions_supported` (`sessions.service.ts:50,386,408`, `header/active-sessions.service.ts:33`). Frontend: `ProcessingSources.tsx:36-42`, `ProcessingSuggestions.tsx`, `ProcessingWorkspace.tsx:559`, `processing/lot-steps.ts:119`, `SlotMeter.tsx:18`, `AgentSessions.tsx:208`, fixtures in `frontend/src/test/`.

- Prerequisites: Task 3.

- Acceptance: the generated schemas for input `/6` and `/7`, proposal `/5` and `/6`, command `/5` and the stage input are byte-identical before and after. `agents-overview` "No session support yet"; `processing-stage-pipeline` "Legacy batch display".

- TDD approach: RED is the schema-equality test, added first and failing if a rebased version changes a field. It is deleted at the end of the task.

- Verification: `pnpm --filter @invimport/contracts test` and `check:generated`; frontend typecheck, lint, tests and build; `pnpm test`; the search check at its task 4 scope. Flow tests: `agents-overview`: `intake-server/tests/agents/agent-session-rows.integration.test.ts` singly; `batch-navigation` and `workflow-status`: `frontend/src/ProcessingShell.feature.test.tsx`.

- Risks and decisions: `ProcessingSuggestions.tsx` and its test are deleted (decision 6 in the proposal). `mergeTags` moves to its own file first, because `SharedTagsChoice.tsx` imports it. A session's estimated quantity reaches Review by its own path (`handlers.service.ts:2920`); tag suggestions have no session producer, which task 1 records as a known issue. Remove the "Processing candidates" block in `LotEvidence.tsx:160-190` if nothing is left to show in it.

- [x] 4.1 Confirm the version dependencies and the frontend consumers.

- [x] 4.2 RED: add the schema-equality test.

- [x] 4.3 Write the kept versions out in full, then delete the old ones and regenerate.

- [x] 4.4 Remove `sessions_supported` and the frontend views, and update the fixtures.

- [x] 4.5 Delete the equality test and run the verification commands.

## 5. Describe sessions as the only mode

- PR delivery: PR-E.

- Outcome: No current doc describes a one-shot run.

- Scope and approach: `ARCHITECTURE.md:60,80`, `intake-server/ARCHITECTURE.md`, `intake-server/src/{processing,agents}/ARCHITECTURE.md` (and remove `research/ARCHITECTURE.md` with its folder), `docs/development.md`, `docs/agent-sessions.md:263-268,636-642`, `frontend/ARCHITECTURE.md:43`, `tooling/deployment/README.md:216`.

- Prerequisites: Task 4.

- Acceptance: the search check at its task 5 scope in `design.md`: no doc names a removed profile ID, switch or queue outside the allowed places. `openspec/specs/` is synced in task 10 and is not part of this check.

- TDD approach: none; a docs change verified by search and lint.

- Verification: `pnpm lint:markdown`, the search check.

- Risks and decisions: None.

- [x] 5.1 Run the search and list every doc hit.

- [x] 5.2 Rewrite each passage and re-run the search and lint.

## 6. Delete read paths for shapes nothing writes

- PR delivery: PR-F.

- Outcome: Each stored shape has one reader, for the version written today.

- Scope and approach: unversioned session questions (`retained.service.ts:174`, `brief.service.ts:227`, `read.service.ts:716`), answer `/1`, `LEGACY_QUESTION_STEP_ID` and `legacy_kind` (`contracts/src/questions.ts:8-65`), `SingleAnswerForm.tsx` and `answer-outcomes.ts:68-74`; required `match` on `/7` lot inputs, which are the Research and Images inputs; a `/7` Examine lead input has no `match` field and is unchanged (`stage-input.ts:19-30,75-80`, `stage-outputs.ts:166`, `synthetic-turn.ts:226`) and required `web` (`contracts/src/processing.ts:139-145`, `session-runner.service.ts:647`), with both manifest writers in `processing/session-input.ts` (:88 and :288) changed to seal `web` with both fields off for `synthetic-session/1`, which omits it today; the synthetic-lead checkpoint upgrade (`synthetic-lead-state.ts:352-405`); the nil-UUID history cursor (`history.service.ts:322-333`); `dev/scheduler-owner.ts`; unused exports (`stageOrderFor`, `hasSettingsIntent`, `mediaStoreIdentity`, `agentSessionRawOutput`, `SERVER_ENV_FILE`, `MAX_INVENTORY_READ_BYTES`, `CREDENTIAL_CLIENT_MARGIN_MS`, `TEMPLATE_CHOICES_MAX_CHARACTERS`, unused DTO aliases); frontend `records/useBatchRecords.ts` `existing` fallback and `capture/context.ts` `batchContext`; launcher `vm-provision.cjs:97-98,1116-1127` and `run-test-files.cjs` legacy mode.

- Prerequisites: Task 4.

- Acceptance: the `processing-agent-sessions` delta's "Web settings sealed per attempt" and "Answered questions report their answer and delivery"; `processing-workspace` "Answer kinds in the drawer" scenario "Earlier question format"; `processing-stage-pipeline` "Non-blocking questions with assumptions". A `/7` lot input without `match`, and any session input without `web`, is refused as invalid.

- TDD approach: RED with contract tests that a `/7` Research or Images input without `match` and a session input without `web` fail validation, that a `/7` Examine lead input still validates, that a `/1` answer is refused, and that a newly sealed `synthetic-session/1` lead input and lot input each validate against the revised contract.

- Verification: `pnpm test`, frontend typecheck, lint, tests and build, `pnpm lint:unused` (its baseline shrinks), `pnpm test:dev`. Flow tests, run singly: for `agent-question-answer`, `intake-server/tests/agents/session-worker.functional.test.ts` and `intake-server/src/agents/session/sessions.service.functional.test.ts`, which must still ask and answer a `/2` question end to end; for `agent-web-tools`, `intake-server/src/agents/stage-profile-vm.functional.test.ts` and `intake-server/tests/agents/shared-vm-tools.functional.test.ts`, which must still run a turn with the sealed web settings on and off.

- Risks and decisions: each item is confirmed unused by search before deletion; one that has a writer is left and recorded. A test that seals an input "ungrouped" or without these fields is moved to the full shape.

- [x] 6.1 Confirm each item has no writer, and record the search for each.

- [x] 6.2 RED: the contract tests above.

- [x] 6.3 GREEN: seal `web` for synthetic sessions in both writers, make the fields required and delete the fallbacks, question and answer leftovers.

- [x] 6.4 Delete the checkpoint upgrade, the cursor form, the unused exports and the frontend and launcher fallbacks.

- [x] 6.5 Run the verification commands.

## 7. Delete the credential, status and catalogue leftovers

- PR delivery: PR-G.

- Outcome: The three leftovers BI-011 listed from BI-040 are gone.

- Scope and approach: the guest credential store's code that finishes a recorded `sign_out` or `remove_replaced` change; Claude's status `revision` and the `ProviderStatus` Codex `signing_in` state (a `bench-provider-status` contract change, shipped with its reader); the model catalogue's `p_invalidate`, `invalidation_seq` and fence in `model-catalog/model-catalog.service.ts`, with `tests/support/catalog-mark.ts`. A new migration replaces `request_model_catalog_refresh` without the parameter and drops the column.

- Prerequisites: None. Coordinate with `bi-040-save-agent-settings-together` if it is still open on these files.

- Acceptance: no code records or finishes either credential change; the status contract has neither field; the catalogue refresh has no invalidation path. A guest store that still holds a recorded change fails to open with a typed, visible error.

- TDD approach: RED with a migration test that the function has the new signature and the column is gone, and a store test for the typed failure.

- Verification: `pnpm test`, the model catalogue and credential PostgreSQL files singly, contracts `check:generated`. Flow tests for `settings-agents`, run singly: `model-catalog.functional.test.ts` and `provider-status.service.functional.test.ts`.

- Risks and decisions: the VM image and the server must agree on the status contract; follow `bi-034-catch-version-skew-early`'s rule for the client and manifest level if it has merged. Update the state table row in `design.md` if the migration differs.

- [x] 7.1 Confirm all three are still unused.

- [x] 7.2 RED: the migration and store tests.

- [x] 7.3 GREEN: delete the three paths and add the migration.

- [x] 7.4 Run the verification commands.

## 8. Delete the pre-0065 retained-deployment readers

- PR delivery: PR-H.

- Outcome: The readers are deleted, or the item is handed to BI-011 with the reason.

- Scope and approach: `execution/cutover-bind.service.ts`, `operations/retained-apply.service.ts`, `dev/retained-grants.ts`, `cutover-policy.service.ts:188-198`, `review/runner-config.ts:172`, `deployments.repository.ts:151-180,279`. Only the paths that read a deployment recorded before migration `0065`.

- Prerequisites: `bi-042-write-to-real-inventree` (BI-042) has no open PR or unmerged task on these files.

- Acceptance: effects activation and Apply behave as before for a deployment recorded by current code. If the prerequisite fails, no code changes: the item is added to `openspec/changes/bi-011-remove-unused-legacy-code/README.md` and recorded in `notes.md`.

- TDD approach: existing effects and Apply tests must pass unchanged; fixtures that build a pre-0065 deployment are deleted.

- Verification: `pnpm test`, the operations and execution PostgreSQL files singly. Flow test for `apply-run`, `apply-attachments` and `apply-cancel-recover`, run singly: `intake-server/src/review/manual-runner.functional.test.ts`.

- Risks and decisions: this sits beside the effects cutover, which is out of scope. Stop at the first reader that the cutover still uses.

- [x] 8.1 Check BI-042's open work against the file list and decide: delete here, or hand to BI-011.

- [x] 8.2 Carry out that decision and run the verification commands.

## 9. Delete the cutover drain and the `/2` and `/3` profiles

- PR delivery: PR-I.

- Outcome: `shared-vm-agent/4` is the only VM web profile, and no start sets or reads a drain.

- Scope and approach: delete `agents/vm-drain.service.ts`, `vm-drain.repository.ts`, `drain-build.ts`; remove `config.ts:196-232`, the drain in `main.ts:194-220` and `session-worker-main.ts`, and the fence checks in `examine-trigger.service.ts`, `stable-identity.service.ts`, `session-attempts.service.ts`, `slots.service.ts`, `session-execution.service.ts`, `session-runner.service.ts` and `handlers.service.ts`; remove `requireDrainComplete` from `effects-activation.service.ts:138`, `effects-activation-main.ts:42` and `dev/effects-migration.ts:39`. Profiles: `session-policy.ts`, `worker-profiles.ts`, `session-input.ts`, `model.ts`, `read.service.ts`, `contracts/src/processing.ts:179,261`, `contracts/src/testing/session.ts:19`, and the frontend fixtures `frontend/src/components/processing/fixtures/session-history.ts:34` and `frontend/src/test/session-history.ts:53`. Launcher: `settings.cjs:197-230`, `stack.cjs`, `environment.cjs`, `dev.cjs:400,402`, `dev/setup.ts:188-198`, the two compose files, `.env.example:103-104`; add `INTAKE_VM_AGENT_DRAIN` to the retired names. Delete the five drain test files, `tests/app/cutover-phase.test.ts` if it only tests the drain build flag, `tests/support/workers/drain-disabled-build.ts`, and the drain cases in the tooling tests; update `table-ownership.json` and `tests/placement.json`. Port the tests that run on `shared-vm-agent/3` for another reason to `shared-vm-agent/4` with `/7` inputs, keeping what they assert: `tests/agents/shared-vm-tools.functional.test.ts` and `src/agents/concurrent-relay-turns.functional.test.ts` (flow tests of `agent-web-tools` and `agent-turn`), the `/3` cases of `stale-slots.functional`, `model-catalog.functional`, `provider-status.service.functional` and `operations.functional`, and any other the search in 9.1 finds.

- Prerequisites: Task 3. Tasks 4 and 9 both edit `contracts/src/processing.ts` and the generated files; whichever merges second rebases and regenerates.

- Acceptance: the drain scenarios of the `development-launcher`, `processing-agent-sessions` and `processing-lot-forming` deltas; "VM web tool sessions run under the stage profile"; the `shared-vm-execution` and `operations-backup-restore` deltas. Effects activation's other preconditions are unchanged.

- TDD approach: RED with a config test that `shared-vm-agent/2` and `/3` are refused, and a launcher test for the retired name. Effects activation tests must pass with only their drain setup removed.

- Verification: `pnpm test:dev`, `pnpm test`, the effects activation and session-runner PostgreSQL files singly, `pnpm lint:unused`, the search check at its task 9 scope, and frontend typecheck, lint and tests for the two fixtures. Flow tests, run singly: `processing-examine`: `intake-server/tests/processing/stage-briefs.functional.test.ts` (new evidence reaching a retained lead after a worker restart, :293-317) and `intake-server/src/agents/session/examine-lead.integration.test.ts`; `agent-web-tools`: `shared-vm-tools.functional.test.ts` and `stage-profile-vm.functional.test.ts`; `agent-turn`: `concurrent-relay-turns.functional.test.ts`; `agent-cancel-recover`: `stale-slots.functional.test.ts`; `settings-agents`: `model-catalog.functional.test.ts` and `provider-status.service.functional.test.ts`; `operations-maintenance`: `operations.functional.test.ts`; `dev-launcher`: `dev-stack.functional.serial.test.ts`.

- Risks and decisions: after this task, VM web tools exist only on the `/7` pipeline. A ported test whose guarantee holds only for `/6` with web tools is deleted with that reason in the PR body. `handlers.service.ts:427-433` defers citations for `/3` only; confirm `/4` never took that path. The PR body names the rows that stop loading (`/2` and `/3` sessions).

- [x] 9.1 Confirm the fence checks and profile references by search, and list the callers of `requireDrainComplete`.

- [x] 9.2 RED: the config and launcher tests.

- [x] 9.3 GREEN: delete the drain, the fence checks and the two profiles, and regenerate contracts.

- [x] 9.4 Delete the drain tests, port the other `/3` tests to `/4`, and update the registers and docs that name the drain.

- [x] 9.5 Run the verification commands and the search check.

## 10. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change bi-069-remove-retired-processing-paths`, strict validation, `pnpm test:obligations`, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [x] 10.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [x] 10.2 Run `pnpm openspec:overlap --change bi-069-remove-retired-processing-paths`, then sync the delta specs into the main specs.

- [x] 10.3 Edit by hand what deltas cannot: the Purpose of `processing-coordination` and `provider-runtime`, delete `openspec/specs/research-broker/`, and remove its `specsWithoutFlow` entry. Run the removed-name search over `openspec/specs/` and reconcile what is left, including `shared-vm-agent/3` in `app-settings` "Agent settings section" (:79, :173), which `bi-040-save-agent-settings-together` also modifies.

- [x] 10.4 Record final open items in `notes.md`, archive the change and update the BI-069 and BI-011 links to the archived path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-index-updates` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
