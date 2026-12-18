# Implementation notes

Planning only so far: the plan is on draft PR #1037 and no task has started.

## Changes to the plan

Changes made during plan review are under "Plan review rounds".

- **2026-12-18T19:15+11:00, task 1 (PR-A):** `batch-settings-journey.functional.test.ts` is not rewritten on the session route and leaves the `capture-proposed-values` flow. Running the Examine lead on the journey's fixture needs `manualFixture({ sessions: true })`, which turns on Match and the `/7` Review gate; preparation for Packet A then fails on `match_validation_unavailable` and the photo requirements, which the journey is not about. The journey now has the operator enter the count, and keeps every other assertion, including reference selection and creation. `processing-suggestions.functional.test.ts` carries the flow alone: the lead's estimate rests on a photo the real decoder decoded, stays an estimate until the operator sets the quantity, and a lot the operator counted is left as it is. `design.md` and `tasks.md` say so.
- **2026-12-18T19:15+11:00, task 1 (PR-A):** `operator-retirement.integration.test.ts` moved to the `/7` session pipeline, not `/6`: on an earlier input the claim gate does not stop a retired lot's session ([#1043](https://github.com/MitchReyno/InvenTree-Importer/issues/1043)). One comment-only line in `src/agents/session/claim-gate.service.ts` marks it, the only non-test `src` edit in task 1. The case about the held lane is deleted: only the one-shot runner holds the lane.
- **2026-12-18T19:15+11:00, task 1 (PR-A):** the search for default users also has to cover `manualFixture({ processing: true })`, which named no profile and so ran the one-shot fallback. It now serves `synthetic-session/1` on the bridge route, with `oneShotProcessing` for the one case that still needs the one-shot profile.
- **Task 2 deletes `tooling/dev/profile.cjs` instead of trimming it.** The plan removed one branch. With every profile running sessions the module had no decision left, so the launcher names the session worker in a constant and `tooling/tests/dev-profile.test.cjs` goes with the module.
- **Task 2 takes the prepare, approve and apply steps out of `dev-stack.functional.serial.test.ts`.** The plan expected to rewrite only its sessions-off line. On the default profile that test's lot cannot be prepared ([#1049](https://github.com/MitchReyno/InvenTree-Importer/issues/1049)), which the one-shot profile hid because it has no Match gate. The test now proves the launcher's session worker runs Examine on the uploaded photo and forms a lot, and that the stack runs the `agents` and `apply` children and no `processing` child. It no longer proves that the launcher's apply child applies a run; `src/review/manual-runner.functional.test.ts` still covers the runner process.

## Unexpected challenges

- **2026-12-18T16:45+11:00, plan:** The OpenSpec validator refuses a MODIFIED requirement that drops a scenario the main spec has. Retired scenarios keep their heading and state the behaviour after the removal.
- **The default `pnpm dev` stack cannot prepare a lot (task 2).** Review answers `match_validation_unavailable` for a lot on the mock inventory's own Part. Filed as [#1049](https://github.com/MitchReyno/InvenTree-Importer/issues/1049); the cause there is a likely one, not confirmed.
- **The scripted lead races a test's own edits (task 2).** On a session profile the worker starts Examine about 20 seconds after the last upload, and its lot changes the batch revision. The full-stack test waits for the lead to finish before it edits.

## Decisions made during implementation

The owner's planning decisions are in `proposal.md`.

- **2026-12-18T19:15+11:00, task 1.1:** searches and matches. (1) `processingFixture(` calls that name neither `profileId` nor `source`, under `intake-server/src` and `tests`: 47 test files and three support modules (`processing-process.ts`, `research-processing.ts`, `fixtures/processing-browser.ts`). With the default changed, 33 test files passed unchanged and 14 failed. (2) `manualFixture(` with `processing: true` and no `match`: `attention.integration`, `header-match-work.integration`, `batch-settings-journey.functional`. (3) `INTAKE_PROCESSING_PROFILE` under `tests` and `e2e`: `support/manual-process.ts` only. (4) The core-flow search over the register's tests still matches, after this task, only tests owned by later tasks: `processing-worker.functional`, `processing.integration`, `research-processing.functional`, `research.integration` and `dev-stack.functional.serial` (tasks 2 and 3), the `shared-vm-agent/3` tests (task 9), `ProcessingShell.feature` (task 4), and a `reading` literal in `stage-outputs-stale-edits.integration` and `model-catalog.functional` for task 3 to check.
- **2026-12-18T19:15+11:00, task 1.3:** of the 14 failing files, 12 call the one-shot runner (`claimProcessingCommand`, `acceptEnvelope`) directly. Moved to sessions: `header-work`, `read.query-counts`, `operator-retirement`, `inbox.functional`, `batch-defaults.integration`, and two new session cases in `drizzle-processing-bigint`. Left on the one-shot profile by name, for task 3 to delete with the runner: `processing-compatibility` (3 cases), `processing-dependencies` (7), `processing-media.functional` (1), `processing.integration` (2), and one case each in `drizzle-processing-bigint`, `drizzle-domain`, `answered-questions`, `session-questions`, `provider-status.service.integration` and `attention.integration`. Each is about the runner's envelopes, lineage, lane or `/1` questions.
- **2026-12-18T19:15+11:00, task 1.4:** the start-command test (`src/processing/routes.start.integration.test.ts`) passed against current code with no source change. The fixture's HTTP helper claims lot groups after each command, so the `/7` cases run their start inside `fixture.beforeClaim`, read the job with no attempt and the unchanged attempt count, and then run the claim themselves.
- **2026-12-18T19:15+11:00, task 1.3:** on sessions a retired lot's open question stays open and its answer is refused with `lot_retired` (409); the one-shot runner answered `stale_question` (412) and showed the job superseded. The moved test asserts the session behaviour.
- **Task 2.1 searches.** `INTAKE_USE_AGENT_SESSIONS`, `processingWorker`, `processing-main`, `DEV_PROCESSING_READY`, `native agent supervisor`, `native-agent/1`, `synthetic-research` and `unsupported_agent_settings` across `tooling/`, `docs/`, `.env.example`, `package.json` and `intake-server/tests/dev`. Left for task 3: `intake-server/clock-rule.json` and `intake-server/package.json`'s `agents:run`, which name server files that task deletes.
- **The sessions switch stays readable from an env file (task 2).** `tooling/dev/environment.cjs` keeps the name in its list, beside the other retired names, so the launcher can refuse it instead of ignoring it.
- **`unsupported_agent_settings` is gone (task 2).** VM agents without sessions was its only case.

## Plan review rounds

Bar: a finding blocks when the plan, followed as written, would break the build or a delivery PR's own checks, delete or change code sessions use, state in a delta a session behaviour the code does not have, miss a dependency that makes a task impossible in its order, or break a repository rule. Wording-only findings do not block. Reviewer: GPT-6.2 Sol through Codex, read-only.

- **Adversarial pass before round 1 (`c9b779694`):** tried to break the delivery order. Found that task 2 refused one-shot profile IDs in the server while one-shot process tests still start workers with one; moved the refusal to task 3. Added the `agents:run` script and the reap check's lane lines to task 3. Noted that tasks 4 and 9 both edit the contracts.

- **Round 1 (`c9b779694`), 7 blocking, all accepted:**
  1. The search check could not pass in task order. Fixed: staged scope with allowed places.
  2. The start-command test used a pipeline that does not queue attempts at once. Fixed: a `/6` route part and a `/7` route part.
  3. The start requirement omitted Match gating. Fixed: stated per pipeline version.
  4. Requiring `web` would reject new synthetic inputs. Fixed: both writers seal it off first.
  5. The flow inventory missed `agent-turn`, `agent-web-tools` and others. Fixed, then replaced by a rule in round 2.
  6. The capture proposal tests cannot move by a fixture change. Fixed: rewritten on the session route. Found with it: tag suggestions have no session producer; recorded as a known issue to file in task 1.
  7. The channel secret is not checked at a `/7` start. Fixed: the delta states what the code does; task 3 checks the claim path.

- **Impact check before round 2 (`05a2bc808`):** the `/6` route rests on `configuredInputVersion` (`stage-policy.service.ts:66-73`), read directly; sealing `web` is ordered before requiring it; the Examine estimate route exists (`handlers.service.ts:2920`); searched `agents/tools` and `review` for tag handling and the Auto setting and found none. Restored two start-command scenarios dropped while rewriting.

- **Round 2 (`05a2bc808`), 6 blocking, all accepted:**
  1. Task 3's search still covered Markdown that task 5 owns. Fixed: Markdown waits for task 5.
  2. `dev-saved-logs.test.cjs` reads the worker files task 3 deletes. Fixed, with a reader rule for every deleted file.
  3. Job identity still promised an attempt at once on a `/7` re-queue. Fixed: both routes stated, with a `/7` scenario.
  4. "Provider bounded supervision and reap" kept the one-turn runner's outcome contract. Fixed: restated for session turns; task 3 confirms the mapping.
  5. The flow inventory missed `capture-references`. Fixed by a rule and a searched table.
  6. No review record. Fixed: this file.

- **Not converging by cases:** rounds 1 and 2 both found inventory gaps (flows, files that read deleted files) and pipeline-version gaps. The plan now states the three rules those cases share (`design.md`, "Inventory gaps") and the flow table is a search result, not a hand list.

- **Impact check before round 3:** ran the flow search over every registered test (19 flows match, one a false match) and the reader search over tooling, configuration and tests for each file the plan deletes; both results are in `design.md`. Checked the limits the rewritten provider requirement names: `DEFAULT_LIMITS` in `agents/child.ts` still bounds admission, catalogue and sign-in children, and the session cancel poll is 500 ms (`session-runner.service.ts:160`). The session outcome mapping in that requirement was not read line by line; task 3 confirms it.

- **Round 3 (`f11869a39`), 3 blocking, all accepted:**
  1. Job identity assumed one attempt per `/7` lot; a lot leaving a larger group leaves the group's attempt running. Fixed: the delta states only the job's side and points to the lot-group requirements.
  2. The provider outcome mapping listed three states where sessions have more. Fixed: the mapping is no longer restated; the requirement points to processing-agent-sessions.
  3. A `/7` start queues without resolving a provider; the claimer waits (`lot-claim.service.ts:215-218`). Fixed: both cases stated, with a `/7` scenario.
  - Non-blocking, fixed: the manual-process fixture takes the `/6` bridge route; four more e2e flows listed; the switch's second reader named.
  - Out of scope, pre-existing: `processing-lot-forming` says a lead needs a saved agent default, which synthetic sessions do not. Added to BI-011's candidates.

- **Design change after round 3:** all three blocking findings were one class, a rewritten requirement describing sessions inexactly, for the third round running. The plan no longer restates session behaviour: a modified requirement says what the removal changes and what was read in the code, and points to the owning session requirement for the rest (`design.md`, "Inventory gaps").

- **Impact check before round 4:** read `supersede.service.ts:24-46` (a lot with peers leaves its group; only a whole group's attempt is superseded; open questions are superseded either way) and `lot-claim.service.ts:205-222` (no selection returns `waiting`) before writing the two deltas. Checked that the requirements now pointed to exist by name in `processing-agent-sessions` ("Research and Images sessions serve lot groups", "Lots leave a group individually"). Re-read every other MODIFIED block for a restated session behaviour: the start command's `/7` paragraph matches `jobs.service.ts:104-135` and `match/start.service.ts:25-60`; the held-capacity and launcher blocks only delete the lane, drain and switch.

- **Round 4 (`c79eede00`), 2 blocking, both accepted:** both are sentences that `main` already has, inside requirement blocks this change must copy whole. "Saved settings with no provider on … queuing then fails" is not true of a `/7` start, and the "Raw output stays out of logs" scenario promised a stored record unconditionally. Fixed in the copied blocks. Non-blocking, fixed: the fixture's route default is already `bridge` (`/6`), so the plan says it stays; task 1 names three re-queue scenarios.

- **Impact check before round 5:** both edits narrow a claim and add none. Re-read the two requirement blocks whole after the edit. The fixture default was read at `tests/support/processing.ts:165-172`; the `/7` part of the new start test sets the `local` route.

- **Round 5 (`345e06d39`), 3 blocking, all accepted:**
  1. The raw-output scenario still promised what a stored record holds. Fixed: retention and contents are left to processing-agent-sessions.
  2. Task 6 required `match` on every `/7` input, which would reject Examine lead inputs. Fixed: lot inputs only (`stage-input.ts:19-30`).
  3. The drain-switch scenario refused an empty value, which the retired-name guard treats as unset. Fixed: any non-empty value.
  - Non-blocking, fixed: task 1.4 registers `session-worker.functional` on `processing-start`.

- **Impact check before round 6:** read `stage-input.ts:17-31,72-81`: `match` is on the lot scope only, so the lead input is untouched by task 6. Searched the plan for every other mention of `match` being required and of "any value" for a retired switch; the env-file scenario names concrete non-empty values and needs no change.

- **Round 6 (`360a5e603`), 2 blocking, both accepted:**
  1. "Held capacity writes need the supervisor lock" still required `/1` lane claims. Fixed: a MODIFIED block without the lane clauses.
  2. Task 6 changes two flows without naming their tests. Fixed, and stated as a rule: a task that changes what a flow does names its tests even when it edits none; tasks 7 and 8 gained theirs.
  - Non-blocking, fixed: `shared-vm-execution` "Scoped guest execution and tool access" now names `/4`; `app-settings` is reconciled by hand in task 10.3 because `save-agent-settings-together` modifies the same requirement.

- **Impact check before round 7:** searched every main spec requirement for the removed names (lane, `/1` worker, the one-shot and `/2`, `/3` profiles, drain, the two switches, `reading`, `identifying`) and compared against the deltas. Left uncovered on purpose: `app-settings` (shared with BI-040, task 10.3), the `header-workflow-status` lane wording (still true; BI-011), and relay "lanes" in `shared-vm-execution`, which are a different thing.

- **Round 7 (`6d3d5959d`), 1 blocking, accepted:** task 9 named no test for `processing-examine`, whose lead-resume behaviour the drain removal changes. Fixed: `stage-briefs.functional` and `examine-lead.integration`. Another case of round 6's rule, so the rule was applied to every task this time: tasks 4 and 9 now list their flow tests by flow. Non-blocking, fixed: two frontend fixtures that name `shared-vm-agent/3`. Five reviewer runs before this one returned no review and were not counted.

- **Impact check before round 8:** went through the flow table row by row and checked that each task named in a row lists that flow's tests in its Verification line: tasks 1, 2, 3, 4, 6, 7, 8 and 9 do.

- **Round 8 (`ebd1da2f4`): no blocking findings.** Two non-blocking notes, fixed afterwards without another round because they change wording only: the flow table now names tasks 6, 7 and 8 on the rows whose tests those tasks run, and tests that assert what an applied migration created are exempt from the removed-name search. The reviewer said it did not verify every delta requirement exhaustively against the source in this round.

## Delivery review rounds

- **PR-A, adversarial pass (`59912d7a0`):** recorded with the commit's impact check and in the PR body. It found [#1043](https://github.com/MitchReyno/InvenTree-Importer/issues/1043).

- **PR-A, round 1 (`59912d7a0`), 2 blocking, both accepted:** the `/7` start cases could not see the state before the fixture's claim, so a start that sealed an attempt at once would have passed; and the re-queue case compared row counts instead of reading the earlier attempt's history. Fixed: `beforeClaim` on the fixture and pre-claim assertions in all three `/7` cases; the re-queue case reads the attempt's entries through `readSessionHistory`, requires a question and a proposal among them, and compares them after the re-queue apart from the question's state.

- **PR-A, impact check before round 2:** `beforeClaim` only turns off the claim after a command while its callback runs and restores it in `finally`; `http` is unchanged for every other caller (searched `beforeClaim`: the start test only). The history comparison leaves out one field, the question state the re-queue is meant to change, which the case asserts separately.

- **PR-A, round 2 (`6ae4ec1c9`, with `main` merged), 1 blocking, accepted:** the larger-group re-queue case did not assert the leaving lot's state or the attempt count before the claim, or what the claim then does. It is round 1's finding again in the one case that fix covered least, so all three `/7` cases now assert the same four facts before the claim (no attempt, state `unclaimed`, the next queue generation, the attempt count unchanged) and the attempt the claim then seals. Two non-blocking notes: the suggestions test now registers its media cleanup when the media fixture is made; the new tests start session turns with `runSessionTurn` directly, not through `ownedTask`, as the other `formedBatch` tests do, and that is left as it is.

- **PR-A, impact check before round 3:** test-only edits to two files. Searched the start test for every pre-claim block (three) and checked each has the four assertions; the group attempt's own state stays asserted as `queued`.

- **PR-A, round 3 (`6ae0ba35e`), 1 blocking, accepted:** the retired-lot case's control checked only the 202 for the active lot. It now asserts the queued job, its attempt and the receipt's IDs. A first run of this round reviewed staged changes, because the commit had been stopped by a hook, and is not counted.

- **PR-A, not converging by cases:** rounds 1 to 3 each found a start-test case asserting less than its scenario states. The shared rule is that each THEN clause of a scenario has its own assertion. Went through the eleven scenarios clause by clause against the test and added the two still missing: the re-queued attempt's input is a new one, and a start Match refuses creates no attempt.

- **PR-A, impact check before round 4:** `main` was merged twice (`6ae4ec1c9`, and again for #1041). The second merge conflicted in `tests/support/processing.ts`, where #1041 added the claim's pacing argument on the line this change guards with `beforeClaim`; both are kept. Searched `claimLotGroups(` under `src` and `tests`: every test call passes `UNPACED`, including the start test's own. The 23 changed or dependent test files pass on the merged tree.

- **PR-A, round 4 (`251194efe`), 2 blocking, both accepted:** the same class again. The `/7` start case now asserts the waiting jobs are exactly Images and Research with the receipt's IDs, and the re-queue case requires a retained status message beside the question and proposal. Stopping rule for this class from here: a start-test case that could assert more, where the missed regression is not a defect today, is recorded as one Testing known issue and does not block.

- **PR-A, round 5 (`ea78cedf9`): no blocking findings.** One note on test strength is [#1048](https://github.com/MitchReyno/InvenTree-Importer/issues/1048).

- **PR-A, after round 5:** CI's End-to-end job failed on `ea78cedf9`. `e2e/journeys/routes.spec.ts` expected the Agents page to say sessions are unavailable, which held only while the e2e server ran the one-shot profile. The journey now expects the sessions summary. The earlier search for one-shot names under `e2e` could not find text that depends on the profile; the journeys should have been run locally before the first push, and were for this fix.

- **PR-B, scope and bar:** task 2 only: the launcher cannot select a one-shot run and refuses the retired switch. Non-goals: server code, the drain switch (task 9), fixing [#1049](https://github.com/MitchReyno/InvenTree-Importer/issues/1049). Blocking: a `pnpm dev` start an ordinary developer makes that now fails, starts the wrong worker or silently ignores the retired switch; a launcher test that no longer proves what it says. Tooling bar: only what the repository or a planned task hits.

- **PR-B, adversarial pass (`beab1e066`):** tried each value of the retired switch, alone and with other retired names: all refused, no value echoed. Every combination of the three remaining switches gives a session profile. A leftover child the lock could no longer identify: records the current launcher writes carry a start time and never use the fragment table. `agents:reap` now always reads the writer URL, as session profiles already did. Found two things in the full-stack test: its edits raced the scripted lead (fixed by waiting for the lead), and Review blocks its lot on the default stack ([#1049](https://github.com/MitchReyno/InvenTree-Importer/issues/1049)).

- **PR-B, round 1 (`394d2755b`), 1 blocking, accepted:** `docs/development.md` still said real agents without sessions start the single-result supervisor, and named `synthetic-research/2` as a qualification profile. Both sentences are corrected. Impact check: docs only; searched the guide again for `single-result`, `without sessions`, `native-agent/1` and `synthetic-research`. The one match left is `lane_child_unverifiable` in the held-capacity table, which describes server behaviour task 3 removes.

- **PR-B, round 2 (`4d55125a3`), 1 blocking, accepted:** the guide's "an existing `.env` keeps working" no longer holds for a file that sets the retired switch; the sentence now says so. Two rounds have found only wording in `docs/development.md`, so further wording-only findings there are batched and do not block.

## Open items

- [#1042](https://github.com/MitchReyno/InvenTree-Importer/issues/1042): Auto tags has no effect on session profiles (found in task 1; the setting and its requirement stay).
- [#1043](https://github.com/MitchReyno/InvenTree-Importer/issues/1043): on an input earlier than `/7`, a queued stage session for a retired lot still runs (found in task 1).
- [#1049](https://github.com/MitchReyno/InvenTree-Importer/issues/1049): on the default `pnpm dev` stack Review cannot prepare a lot, so the full-stack launcher test's prepare, approve and apply steps are out until it is fixed (found in task 2).
- [#1048](https://github.com/MitchReyno/InvenTree-Importer/issues/1048): the start-command re-queue test does not require the retained message to be a status entry (review of task 1).
- Task 3 deletes the one-shot cases task 1 left named (listed under "Decisions made during implementation") and removes `oneShotProcessing` from `tests/support/manual.ts`.
- Check what a `/7` group claim does when the channel secret is missing (task 3).
- Deferred limits owned by BI-011 are listed in `design.md`.
- Out of scope, pre-existing: the `processing-lot-forming` wording on a saved agent default (BI-011 candidates).
