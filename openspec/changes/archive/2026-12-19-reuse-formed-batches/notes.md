# Notes

## 2026-12-18

A resumed lead reads `synthetic-lead.json` from its session directory, which is not in the database. The seal keeps that file and each clone starts with a copy. Without it, the legacy regroup case leaves the research attempt `queued`.

The sealed database is renamed and left with no sessions. Each copy creates its own roles. Sharing the source's roles would put several live copies on a role whose connection limit is 5, and one continuation case holds several copies. The source's roles stay until the sealed database is dropped. `DROP OWNED` on them removes objects the lead created, and the copies then resume a lead that does not regroup.

The protected-host peer wait and the no-receipt reap budget are task 2. Splitting `lot-groups` and `stage-briefs` is task 3, and duration-balanced shards are task 4. A split does not remove the repeated lead. The clone does that. The 64-version preparation, the large question-figure previews and the 16 fresh-batch-start orders stay as they are.

## 2026-12-18T18:41+11:00

Review of `8851ebaea` left four items below the bar. Task 2's PR fixes them.

Vitest runs global teardown before it stops workers, then stops a fork with SIGTERM, so `beforeExit` never drops that worker's sealed databases. The worker registers the drop on Vitest's stop hook, which runs while the process is still alive. Global teardown still drops a sealed database whose pid is already gone.

A seal that fails after the lead returns closes the tool server and removes the state directory before disposing the fixture. Opening a clone registers that cleanup before the checkpoint or the server, so a failure does not wait until a later process to drop the attempt.

The `DROP ROLE` comment no longer says the role goes when the copy does. The reuse test checks that the two copies use different api and runner roles.

A short `toolWorkerPeerWaitMs` left the malformed protected-host case at 46s. The guest already has the connection; aborting the turn starts the 45s removal proof, which ignores the turn signal. The case now calls `endProofWaits()`, the same end a bridge close uses, and that case took 1.1s. The 45s bound stays. The no-receipt worker sets `INTAKE_TEST_REAP_CHECK_MS` to 6000 and that case took 27s, down from 39s. Unset, `STARTUP_REAP_CHECK_MS` stays 45s. The 12s shutdown delay, the late-proof case and `FAST_CLOCK_SPEED` stay as they are.

## 2026-12-18T18:56+11:00

Adversarial pass before review of `54167b3cc` ([#1040](https://github.com/MitchReyno/InvenTree-Importer/pull/1040)). Scope is task 2 plus the four items left below the bar on `8851ebaea`. A blocking finding is one a caller can reach in normal use, sized to test support: a production wait that moved, or a case that no longer checks what it claims. File splits, duration shards, the 12s shutdown, the late-proof bound, `FAST_CLOCK_SPEED`, and the bulky preparation, preview and order cases are out of scope.

A short peer wait left the protected-host case at 46s. `endProofWaits()` brought it to 1.1s, and the guest-write checks still passed. The same stale-slots file kept the 12s shutdown and the late-proof case. After the reuse test, no `intake_formed_*` database remained. `DROP OWNED` before the rename stays rejected. Two `formedBatch` keys started in the same turn can wait on each other in `namesToKeep`; no caller does that. A failed `COMMENT` after the rename can leave the renamed database until a later drop. It does not leave a session on the template.

## Review round 1, commit 54167b3cc

Read-only review of [#1040](https://github.com/MitchReyno/InvenTree-Importer/pull/1040). Verdict: request changes. Not posted.

Blocking. Parallel Vitest workers can skip sealed-database cleanup. The stop hook uses the same try-lock as the sweep. When two workers stop together, the loser returns without dropping its templates, and the winner can skip them because the loser's pid is still alive. Global teardown runs before those stops finish. `TESTING.md` "Good tests anywhere": tests release their owned resources. Fix: an owner-only cleanup that does not bail on the sweep lock, and a test of overlapping stops.

Below the bar. An `rm()` failure during a failed seal skips fixture disposal, and a rejected server close during clone cleanup skips disposal and directory removal. `CODE_GUIDELINES.md` "Contracts, effects and failures". A failed guest-write assertion never reaches `endProofWaits()`, so teardown can sit on the 30s join. `TESTING.md` "Good tests anywhere". Put the socket destroy, abort and `endProofWaits()` in a `finally`.

The guest-write checks still run before the proof ends. Only the no-receipt case sets the 6000 ms override, and only the session worker reads it. Production defaults, the late-proof bound and the shutdown delay are unchanged. The reuse test checks distinct roles. `DROP OWNED` stays out.

## Review round 2, commit e2f9c3af8

Read-only review. Verdict: request changes. Not posted.

Blocking. The new test created its databases before it held the sweep lock, so a parallel sweep could drop them, and nothing checked that a database of another pid stayed. The test now waits for the lock, creates the databases on that connection, and keeps a third database that the owner drop must leave. Widening the owner drop to every formed database failed that test. Restored, it passed, and no `intake_formed_*` database remained.

Below the bar, same class as round 1: a failed release still skipped a later one. A test's formed batches now share one cleanup. A failed lead keeps its error and still closes the server and removes the directory. A failed database close still attempts the drop, and one sealed database's drop failing does not skip the next. `testCleanup` itself still stops at the first hook that throws. That is the kit's rule.

## Review round 3, commit ddcc89e61

Read-only review of [#1040](https://github.com/MitchReyno/InvenTree-Importer/pull/1040). Verdict: approve. Not posted. The overlap test holds the sweep lock before it creates databases, and a database of another pid must stay. No production wait moved.

Left below the bar. One owner drop rejecting lets the fallback unlock run while the other drop is still going, and a failed drop of the control database is swallowed. A failed `pg_stat_activity` probe skips later sealed databases. A Vitest retry keeps the old formed-batch release list and does not register a new hook. That is the same release class as the two rounds before it, plus the retry. Left here. `testCleanup` still stops at the first hook that throws.

Round 1 fixes, reviewed on `54167b3cc`. A stopping worker drops only its own sealed databases and does not take the sweep lock. The sweep still bails when that lock is busy, and the new test holds the lock, checks both databases stay, then drops them together. Putting that bail back into the owner drop left both databases, and the test failed on that. Restored, the file passed, and no `intake_formed_*` database remained. A failed seal, clone or fresh-batch cleanup runs every release and reports each failure. The protected-host case ends the removal proof in a `finally`, so a failed assertion does too. That case still passed.

## 2026-12-18T19:55+11:00

Task 3 splits `lot-groups.functional.test.ts` and `stage-briefs.integration.test.ts` into two files each. Shared helpers live in `tests/support/lot-groups.ts` and `tests/support/stage-briefs.ts`, and those modules import other support with relative paths. Reported titles stay under `describe('lot-groups')` and `describe('stage-briefs')`. The same 45 and 41 cases run, each once.

The photo-preview loop was the only child start in lot-groups. A functional file that starts no process fails the placement guard. The first run of `lot-groups-more.functional.test.ts` passed all 22 cases and then failed that guard. Preview 1 stays in `lot-groups.functional.test.ts` and preview 2 runs from `lot-groups-more.functional.test.ts`, both through `lotLeavingDuringSharedPreview`. Both files then passed, 22 and 23 cases, in 139s and 145s. The stage-briefs halves passed, 21 and 20 cases, in 70s and 68s.

`lot-groups-more.functional.test.ts` stays on the all-pg list with the original file. The settings-revoke example in `bi-033-provision-grants-once` now names `stage-briefs-more.integration.test.ts`.

Adversarial pass before review. Scope is task 3. A blocking finding is a case that ran twice or not at all, a file the placement or shard list misses, or a half that cannot run on its own worker. Duration shards, production waits, and shrinking one case are out of scope.

Each test body matched the file on main before the preview move, and both preview titles still run once after it. The generated helper import `#test/tests/support/` does not resolve, so the test files use `#test/support/`. Support modules import each other with `./`. Leaving the new functional file off `formerPg` would move it to all-process and drop it from all-pg. Both lists include it, and the script test passed. Placement and the collection check passed. The stage-briefs halves reach no process capability the original file did not.

## Review round 1, commit 651df844a

Read-only review of [#1046](https://github.com/MitchReyno/InvenTree-Importer/pull/1046). Verdict: approve. Not posted. All 45 lot-groups cases and all 41 stage-briefs cases are present once, with the same titles. Each functional half starts the decoder child. Neither integration half gained a process start. `run-media-pg` keeps both functional halves on all-pg.

Left below the bar. The lot-groups placement lines name `headerWork` as processing and leave out `header`. The stage-briefs lines say `currentBrief` and `startFreshEligibility` seal a brief, and they do not. The cross-area classification still holds. The reviewed note called a `#test/support/` import relative. Support modules import each other with `./`, and the sentence above now says that.

Opening the pull request, marking it ready, and reopening it produced no Actions run. The next commit is this note, so a `synchronize` event can start CI. The code is unchanged from `651df844a`.

## 2026-12-19T00:55+11:00

Merged `main`. `claimLotGroups` now takes a pacing argument, and every lot-groups call passes `UNPACED`, including the two in `tests/support/lot-groups.ts`. There are 25 calls, the same number as the single file on `main`. The placement entries for `processing-worker.functional.test.ts` and `processing.integration.test.ts` went with those files. The four split files stay.

## 2026-12-19T12:30+11:00

Task 4 assigns the integration and functional shards by duration. Vitest 5 does not split the sorted path list: it hashes each path and slices that list by count. `test:pg` and `test:functional:parallel` now call `scripts/run-duration-shard.cjs`. The seconds come from the Intake Tests speed reports of `main` at `a59b169f7`, run 50370014390. A file with no recorded time takes the median of the files that have one. The longest file goes to the shard whose files so far take the least time. Serial files and the `vm-mounted` files stay out of the functional shards. The collection check and the placement check read the new script as the whole project. A tier baseline still treats that script as a Vitest run, because the shared configuration writes the case list.

The public names of the functional tier used to say process. The intake scripts are now `test:functional`, `test:functional:parallel`, `test:functional:serial` and `test:functional:mounted`. Root `test:intake:process` is gone. `pnpm db:intake test:functional` runs the tier. CI artifacts are `intake-shard-functional-*` and `test-speed-intake-functional`. The media suite is `all-functional`. The placement capability `process` stays, because that word means starting a child. Archived OpenSpec history keeps the old names. `tier_reports.py` still downloads `intake-shard-process-*`, so a reused CI run from before the rename still yields its reports. A baseline started for such a commit uses this workflow, which now names the new scripts, so that measurement needs the reused run.

Local format, markdown lint, the collection check, the placement check and `lint:tooling` passed. The machine was overloaded, so the test suites are left to CI. A draft pull request skips the intake jobs; marking it ready runs them.

The first ready CI run failed **Changed paths**: `test_a_selected_rollup_always_gives_its_verdict` still counted `group: 'process'` after the workflow group became `functional`. That assertion now names `functional`.

## Pre-review, task 4

Scope is duration shards and the public rename of the functional tier. Non-goals: shrinking one bulky case, changing functional concurrency, changing the production 45s defaults, renaming the placement capability `process`, and rewriting archived OpenSpec history. A blocking finding is a file run twice or not at all, a shard the collection check misses, a remaining caller of a removed script name, or a CI rollup that cannot find its reports.

## 2026-12-19T13:16+11:00

CI run [50427416359](https://github.com/MitchReyno/InvenTree-Importer/actions/runs/50427416359) on `ca02ddee2` passed after Functional (4/4) was rerun. The first attempt of that job sat on `actions/setup-node@v6` for more than ten minutes. The rerun finished that step in four seconds and the shard passed. Integration shards took 4m05s, 2m58s, 2m58s and 2m40s of test time. Functional parallel shards took 4m23s, 4m55s, 3m34s and 4m12s.

Adversarial pass before review of `ca02ddee2`. The four integration shards list 129 files, each once. The four functional shards list 101 files, each once. Serial and `vm-mounted` files are absent from the functional lists. Every current file has a recorded duration. Predicted shard totals are equal: 633s integration and 523s functional. `0/4`, `5/4`, `1/0`, `1`, `1/4/1` and `01/4` are refused. An empty `INTAKE_TEST_SHARD` lists every functional file. Living files no longer name `test:process`. The collection check, placement check and `tooling/tests/duration-shard.test.mjs` passed on this commit. Full tiers were left to CI.

## Review round 1, commit ca02ddee2

Read-only review by GPT 6.2. Verdict: request changes. Not posted.

Blocking. `pnpm tier:reports` downloaded pre-rename `intake-shard-process-*` artifacts, then rejected their `test:process:parallel` and `test:process:serial` metadata. A baseline of that commit then called `test:functional:*` on a checkout that does not have those scripts. `problems()` now counts both spellings as the same shard. The shard step runs the old script when the measured `package.json` lacks the new name. A complete old-format run is reused and starts no new baseline.

Below the bar. `tooling/tests/duration-shard.test.mjs` takes its expected file list from the same `projectFiles()` helper the runner uses. The collection check and the CI rollup still compare against Vitest's own list. Left here.

## Pre-review impact check, round 2

The fix changes `problems()` so a report that names `test:process:parallel` or `test:process:serial` counts as the matching functional shard. `tier_reports.py` and `tier-baseline.yml` read that result. `shard_report.py` reads the shard name, not the script. The intake shard step runs the old script only when the measured `package.json` lacks the new name. Current CI still has the new names. A mixed complete set of old and new names passes. An old `1/4` standing in for a missing `2/4` still fails.

Adversarial pass before review of `4d25fca31`. A complete pre-rename report set is accepted. The reuse test starts no new baseline. The workflow fallback keeps the new names on this checkout and resolves `main`'s `package.json` to the old parallel and serial scripts. `test:pg` stays. The GitHub script tests and the collection check passed. Full tiers stay in CI.

## Review round 2, commit 4d25fca31

Read-only review by GPT 6.2. Verdict: request changes. Not posted.

Blocking, same class as round 1. The workflow and the measured checkout can still disagree on script names. Round 1 made a new workflow run an old checkout. A default baseline of this pull request's head still starts `main`'s workflow, which calls `test:process:parallel` and `test:process:serial` on a checkout that no longer has those scripts. The shared rule is that a baseline uses a pushed workflow whose shard scripts the measured checkout can run. `pnpm tier:reports` now keeps the default branch when it can, otherwise a branch that contains the commit and whose workflow matches. `--workflow-ref` still overrides that. The four pairings of old and new workflow and checkout are tested.

Below the bar, unchanged from round 1: the duration-shard partition test still takes its expected list from `projectFiles()`. Below the bar, same compatibility class: the workflow test only checks that the old names appear. Left here.

## Pre-review impact check, round 3

The dispatch path now chooses a workflow ref. Readers are `GithubCli.dispatch` and `pnpm tier:reports`. Reuse is unchanged: a compatible ref is chosen only when a baseline starts. `TESTING.md` describes the default. An explicit `--workflow-ref` still wins.

Adversarial pass before the next review. `main`'s workflow can measure `main` and cannot measure this head. This branch's workflow can measure both. The chosen ref for this head is `test/reuse-formed-batches-shards`. The chosen ref for `main` stays the default. The GitHub script tests passed. Full tiers stay in CI.

## Review round 3, commit 4cc864a46

Read-only review by GPT 6.2. Verdict: request changes. Not posted.

Blocking, same class as rounds 1 and 2. If the topic branch was missing from local tracking refs, the selector returned the same empty result it uses for a verified default, and dispatch started `main`'s workflow. Three rounds found the same class: a baseline can start on a workflow that cannot run the measured scripts. The shared rule is that a baseline starts only after a workflow has been verified against those scripts. The design now asks GitHub for the default branch, branches where the commit is head, and pull-request heads. It reads each candidate workflow and the measured `package.json` from GitHub. Dispatch always passes a verified `--ref`. If none can run the scripts, the command stops. An explicit `--workflow-ref` is checked the same way. A comment that only names the old script no longer counts as a fallback.

Below the bar, unchanged from round 1: the duration-shard partition test still takes its expected list from `projectFiles()`. Left here.

## Pre-review impact check, round 4

Dispatch now verifies a workflow on GitHub before it starts a baseline. Readers are `GithubCli.dispatch` and `pnpm tier:reports`. Reuse is unchanged. `TESTING.md` describes the lookup and the refusal.

Adversarial pass. This head verifies as `test/reuse-formed-batches-shards`. `main` verifies as `main`. An explicit `main` for this head is refused. A missing local tracking ref is no longer consulted. The GitHub script tests passed. Full tiers stay in CI.

## Review round 4, commit eb19e5a7d

Read-only review by GPT 6.2. Verdict: approve. Not posted.

No blocking findings. Dispatch always passes a GitHub-verified `--ref`, and it refuses when no candidate workflow can run the measured scripts.

Below the bar, same compatibility class as rounds 1–3. `workflow_can_measure` returns true when the workflow names no shard script, so a malformed workflow would pass the check. `candidate_refs` keeps a closed pull request's head branch, and a deleted branch then fails the raw contents read instead of being skipped. Unchanged from round 1: the duration-shard partition test still takes its expected list from `projectFiles()`. Left here.

## 2026-12-19T13:37+11:00

CI on `eb19e5a7d` failed **Test / Packages and tooling**: `coverage.test.cjs` still required the shard step to be the one-line `run: pnpm --filter @invimport/intake-server run "$TIER_SCRIPT"`. The fallback added for a pre-rename baseline made that step a script, which starts from `$TIER_SCRIPT` and then runs `"$script"`. The coverage test now checks that pair. **Test / End-to-end** failed after all five journeys passed, with `e2e_runner_not_drained:SIGTERM`, which is [#910](https://github.com/MitchReyno/InvenTree-Importer/issues/910). Intake integration and functional shards passed.

## Review round 5, commit f3a806c61

Read-only review by GPT 6.2. Verdict: request changes. Not posted.

Blocking. The fallback copied `$TIER_SCRIPT` into `$script`, and the collection check only treats an uppercase variable as a matrix script. A misspelled or removed matrix name then passed `node-collection.cjs`. The shard step now reassigns `$TIER_SCRIPT` and runs that name. The collection check also treats a lowercase variable as a matrix script. A regression holds the real intake workflow to reporting a misspelled matrix script.

Below the bar. `shard.json` still records the matrix name, not the fallback name that ran; `canonical_script` already treats the two as the same shard. Unchanged from round 1: the duration-shard partition test still takes its expected list from `projectFiles()`. Left here.

## Pre-review impact check, round 6

The shard step again runs `"$TIER_SCRIPT"`. Readers are the collection check, the coverage test, the CI path test and `workflow_can_measure`, which now looks for `TIER_SCRIPT=` in the fallback arm. The collection regex accepts a lowercase variable so the same miss cannot hide the call again.

Adversarial pass. A misspelled `test:functional:paralel` in the real workflow is reported. The same typo with the old `"$script"` call is also reported after the regex change. A comment that only names the old script still fails `workflow_can_measure`. The collection, coverage, CI path and tier-report tests passed. Full tiers stay in CI.

## Review round 6, commit bf0585c06

Read-only review by GPT 6.2. Verdict: approve. Not posted.

No blocking findings. The shard step runs `"$TIER_SCRIPT"`, the collection check reads that call, and a misspelled matrix script in the real workflow is reported.

Below the bar, same class as round 5. A braced `"${TIER_SCRIPT}"` call would still be skipped. Below the bar, same compatibility class as rounds 1–5: `workflow_can_measure` checks the fallback assignment, not that the run line uses that variable. Unchanged from earlier rounds: `shard.json` records the matrix name, and the duration-shard partition test still takes its expected list from `projectFiles()`. Left here.

## Final open items (PR-Z)

Every PR bundle merged: PR-A ([#1038](https://github.com/MitchReyno/InvenTree-Importer/pull/1038)), PR-B ([#1040](https://github.com/MitchReyno/InvenTree-Importer/pull/1040)), PR-C ([#1046](https://github.com/MitchReyno/InvenTree-Importer/pull/1046)) and PR-D ([#1064](https://github.com/MitchReyno/InvenTree-Importer/pull/1064)). Round 6 approved `bf0585c06`. CI run [50433196942](https://github.com/MitchReyno/InvenTree-Importer/actions/runs/50433196942) passed. `pnpm openspec:overlap --change reuse-formed-batches` reports no sync conflicts, and strict validation passes (`skip_specs: true`, so there are no deltas to sync). Linked BI items: none. `docs/PLANNED_FUNCTIONALITY.md` has no link to update.

Each open item about merged behaviour has an open known issue:

- [#1069](https://github.com/MitchReyno/InvenTree-Importer/issues/1069) (Low): the collection check skips a braced workflow script variable. `TODO(#1069)` at `WORKFLOW_CALL`.
- [#1070](https://github.com/MitchReyno/InvenTree-Importer/issues/1070) (Low): a baseline workflow with no shard scripts is treated as able to measure. `TODO(#1070)` at `workflow_can_measure`.
- [#1071](https://github.com/MitchReyno/InvenTree-Importer/issues/1071) (Low): a deleted closed-PR head branch fails the baseline workflow lookup. `TODO(#1071)` at the contents read in `verified_workflow_ref`.
- [#1072](https://github.com/MitchReyno/InvenTree-Importer/issues/1072) (Low): the duration-shard tests take their expected files from the runner helper. `TODO(#1072)` at the four-shard partition test and at the unset-shard comparison, which uses the same helper.
- [#1074](https://github.com/MitchReyno/InvenTree-Importer/issues/1074) (Low): a failed `pg_stat_activity` probe skips later sealed databases. `TODO(#1074)` at `dropClosedFormedTemplate`.
- [#1075](https://github.com/MitchReyno/InvenTree-Importer/issues/1075) (Low): a Vitest retry keeps the old formed-batch release list. `TODO(#1075)` at `onFormedBatchEnd`.
- [#1076](https://github.com/MitchReyno/InvenTree-Importer/issues/1076) (Low): the lot-groups and stage-briefs placement lines name the wrong helpers. `placement.json` cannot carry a `TODO`.
- [#1077](https://github.com/MitchReyno/InvenTree-Importer/issues/1077) (Low): the baseline workflow test only checks that the old script names appear. `TODO(#1077)` at that assertion.
- [#1078](https://github.com/MitchReyno/InvenTree-Importer/issues/1078) (Low): a baseline workflow check ignores whether the shard step runs the fallback. `TODO(#1078)` at `workflow_can_measure`. Related to #1070.
- [#1079](https://github.com/MitchReyno/InvenTree-Importer/issues/1079) (Low): a failed formed-batch seal can leave the lead's runtime roles. `TODO(#1079)` at `retainAsTemplate`.
- [#1080](https://github.com/MitchReyno/InvenTree-Importer/issues/1080) (Low): two `formedBatch` keys started together can deadlock in `namesToKeep`. `TODO(#1080)` at `namesToKeep`.

Not filed as defects: `shard.json` records the matrix name, and `canonical_script` treats the old and new names as the same shard. A killed process can leave `intake_formed_*` until a later process notices the pid is gone; that is the leftover the sweep already leaves, recorded in `design.md`. The owner drop no longer takes the sweep lock, so the old "fallback unlock while the other drop is still going" item is gone. The overlap test's `finally` still swallows a failed drop of its own databases. Those names use fake pids, so the dead-pid sweep `design.md` describes owns that cleanup. `testCleanup` still stops at the first hook that throws; that is the kit's rule. [#910](https://github.com/MitchReyno/InvenTree-Importer/issues/910), the end-to-end `e2e_runner_not_drained:SIGTERM` flake, predates this change.

Archive rule after two rounds of the same class: a leftover in this change's notes that is still present in merged code is a known issue when it is a defect or unhandled case. That no current caller reaches it is not a reason to dismiss it. A dismissal needs the behaviour to be gone, to be another owner's documented rule, or not to be a defect.

## Pre-review, archive

Scope is archiving `reuse-formed-batches` after PR-A through PR-D merged, recording the leftover defects, and marking each one-site defect. Non-goals: fixing the filed known issues, removing worktrees before the archive PR merges, and rewriting the delivered code. A blocking finding is an unchecked task, a leftover active change directory, a missing known issue for an open merged-code defect, a `TODO(#n)` that names a closed or missing issue, a docs claim that no longer matches the tree, or a TODO placed so it changes behaviour.

Adversarial pass before review. The active directory is gone and the archived files are present. `tasks.md` has eight checked boxes and none unchecked. No living file still names `openspec/changes/reuse-formed-batches`. `docs/PLANNED_FUNCTIONALITY.md` has no link to update. The four TODOs sit on the sites the issues name, and the unset-shard test has the same `projectFiles()` comparison as the partition test. The collection check, the duration-shard tests, `pnpm test:known-issues` and the Python format check passed. Full tiers stay in CI.

## Review round 1, commit af3c1ab5a

Read-only review by GPT 6.2 of [#1073](https://github.com/MitchReyno/InvenTree-Importer/pull/1073). Verdict: request changes. Not posted.

Blocking. The final notes said every open item about merged behaviour had an issue, and listed only PR-D's four items. Earlier rounds had left other merged-code items: the `pg_stat_activity` probe, the Vitest retry release list, the placement `why` text, the baseline test that only looks for the old names, and `workflow_can_measure` ignoring the run line. Those are now #1074–#1078.

Below the bar. #1071's TODO sat on `candidate_refs`; it now sits on the contents read. #1072's issue named only the partition test; the issue now names both sites. The PR title follows this change's `tasks.md` subject. The PR body now lists the Prettier and remark checks.

## Pre-review impact check, archive round 2

The new TODOs are comments. Readers of `database.ts`, `lot-pipeline.ts`, `tier_reports.py` and `test_tier_baseline.py` still see the same behaviour. Search of this change's TODO comments: `rg "TODO\\(#10(69|7[0-9])"` in the files this pull request touches. At `5c8e9a039` that was eight code sites, with two comments for #1072. `placement.json` has no comment syntax, as with #928.

Adversarial pass. Each leftover from the round notes was checked against the tree. The probe, the retry list, the placement text, the old-name assertions and the run-line gap are still present. The owner-drop lock item is gone. The retry claim matches `testCleanup`'s note that Vitest reuses the context and drops the previous hooks.

## Review round 2, commit 5c8e9a039

Read-only review by GPT 6.2 of [#1073](https://github.com/MitchReyno/InvenTree-Importer/pull/1073). Verdict: request changes. Not posted.

Blocking, same class as round 1. Two leftovers dismissed as not defects are still unhandled fixture cases: a failed `retainAsTemplate` can leave the lead's roles, and two `formedBatch` keys started together can deadlock in `namesToKeep`. Those are now #1079 and #1080. Rounds 1 and 2 both found leftover merged-code items that the notes had not filed. The shared rule is written above.

Below the bar. The pre-review non-goal still named only #1069–#1072. #1076's issue text is slightly broader than the `-more` placement line. The PR title still follows `tasks.md`.

## Pre-review impact check, archive round 3

The new TODOs are comments on `retainAsTemplate` and `namesToKeep`. Readers still see the same retain and cache behaviour. Search of this change's TODO comments: `rg "TODO\\(#10(69|7[0-9]|80)"` in `database.ts`, `formed-batch-template.ts`, `lot-pipeline.ts`, `tier_reports.py`, `test_tier_baseline.py`, `node-collection.cjs` and `duration-shard.test.mjs`. Matches are the sites for #1069–#1072, #1074, #1075 and #1077–#1080.

Adversarial pass. `retainAsTemplate` closes the pool before the rename and the `COMMENT`. A throw leaves `retained` false and `runtimeRoles` filled, and `disposeAllocated` then queries the closed pool. `namesToKeep` walks the live map and awaits other pending builds. Two new keys can each see the other. The remaining dismissals were checked again against the shared rule.

## Review round 3, commit b752b2c66

Read-only review by GPT 6.2 of [#1073](https://github.com/MitchReyno/InvenTree-Importer/pull/1073). Verdict: approve. Not posted.

No blocking findings. The change is archived, every task is checked, and every leftover from the earlier rounds is filed or dismissed for a reason the shared rule allows.

Below the bar. The overlap-test dismissal used a recovery argument instead of an allowed reason. The round-2 and round-3 search records claimed a repo-wide TODO search. The PR body's Not covered list left out two dismissals the notes give. Those notes and the PR body were corrected after this round. The PR title still follows `tasks.md`. #1076's issue text is unchanged.

## Pre-review impact check, archive round 4

This commit only corrects the archived notes. No code reader changes. Search: the same TODO search as round 3, plus a read of the final open items against the shared rule.

Adversarial pass. The overlap-test dismissal now uses an allowed reason. The search records name the files and the issue numbers. The Not covered dismissals in the notes still match the remaining code.

## Review round 4, commit 0da22ba1d

Read-only review by GPT 6.2 of [#1073](https://github.com/MitchReyno/InvenTree-Importer/pull/1073). Verdict: approve. Not posted.

No blocking findings. The change is archived, every task is checked, the eleven known issues are open with their fields set, and each TODO sits on the site its issue names.

Below the bar. The PR title still follows `tasks.md`. #1076's issue text is unchanged. The round-3 notes paragraph now records the findings rather than the later corrections. The archive bar now includes a TODO that changes behaviour.
