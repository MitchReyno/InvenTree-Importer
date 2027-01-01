# Implementation notes

Tasks 1 to 7 and 11 are delivered; tasks 9 and 10 are left. Planning was asked for on 2026-12-17; the owner's three decisions are in the proposal.

## Changes to the plan

- **2026-12-17T19:30+11:00, after task 2 merged ([#991](https://github.com/MitchReyno/InvenTree-Importer/pull/991)): coverage moves into the test jobs.** The owner's requirement, in three messages: "The coverage should be collected as a part of the standard test CI jobs", "Not its own job which runs tests a second time", and "There should only be a single coverage job, which will collect the coverage from all the finished test jobs". The plan had the opposite: coverage jobs of their own, and a rollup beside them. What changed:
  - New task 11 and bundle PR-I, placed before PR-C. The design gains "Coverage in the test jobs".
  - Tasks 4 and 7: the rollup `Coverage / Obligations` is now the one `Coverage` job. The results file, the second attempt and the attempt deadline are dropped, because a level is measured when its test job succeeded and left its report, and nothing needs storing for that.
  - Task 8 gains one decision: whether a succeeded test job with no report still fails the job once it is required.
  - Task 9 and `add-test-coverage` task 4: the integration and functional shards will set the variable themselves; there are no coverage shards to add.
  - Cost accepted: the required test jobs are slower by what measuring costs, and a test that fails only when measured now fails a required job.

- **2026-12-30T13:58+11:00, the owner removes task 8 and PR-G: the Coverage job does not become a required check.** The reason is that coverage is advisory: an agent reads a failed coverage result and judges the case, as [workspace checks](../../../docs/workspace-checks.md#before-merging) now says. [#1653](https://github.com/MitchReyno/InvenTree-Importer/pull/1653) carries both that rule and this change to the plan.
  - Removed: task 8, PR-G, the qualification step in the design's "Report first, then binding", and the fallback in BI-067's README that took task 8 over. The other tasks and bundles keep their numbers, and 8 and PR-G are not reused, so earlier entries here still read correctly.
  - Task 8.4's open decision is settled as things stand: a test job that passed and left no report still fails the Coverage job.
  - Task 8 owned two deferred limits in the design's risks: a rerun can gather an earlier attempt's reports, and a download that reports success is trusted. Both are now [#1657](https://github.com/MitchReyno/InvenTree-Importer/issues/1657).
  - Task 9 and BI-067 pointed to task 8's qualification as the model for making a report bind. They now ask for a survey of the Coverage job's reports on open pull requests, and "bind" means failing that job, which stays advisory.
  - Checked: neither change has a spec delta (`skip_specs: true`), and no main spec asks for Coverage to be required. No code or workflow changes: the job already fails as described and was never required.
  - Impact check: searched both changes, the guides, the workflows and `tooling/` for task 8, PR-G, qualification and "required". Older entries in this file that name them are left as history. Tried reading the plan as someone picking up task 9, archiving the change, or planning BI-067: each prerequisite now names only work that exists.

## Unexpected challenges

- **2026-12-17T15:40+11:00, planning:** The intake server's unit and policy coverage is 34.5 percent of lines, against 89 to 94 percent in the other four suites. The cause is what is measured, not what is tested: its SQL and route code is run by integration and functional tests, which no coverage run sees yet. A unit floor on that code would have put about 200 data-layer files in debt and pushed later work toward unit tests that fake the database. The design leaves those files out of the coverage rule, holds them by their integration tests, and only reports their figures once the integration tier is measured (task 9).

## Decisions made during implementation

None yet.

## Review record

- **2026-12-17T15:55+11:00, adversarial pass before round 1 (draft plan, before the first commit):** read the design as someone refactoring, deleting code and adding a spec.
  - Deleting covered code from a listed file lowered its percentage and failed a no-drop rule, though nothing got worse. The entry now records uncovered lines and branches, which a deletion does not raise.
  - Splitting an untested file, or moving an untested function, made a new file that owed everything, under a list that could only lose entries. The rule is now per package: the totals do not rise above the base branch's, and entries may move within that. The trade this allows (a new untested file for a deleted one) is stated as accepted, since the list's diff shows it.
  - The changed-lines rule counted a moved function as new uncovered lines. Lines whose text the same pull request removes are left out.
  - A hand-added debt entry for an existing file was not refused by the first wording, which only refused entries for new files. The per-package totals cover it.
  - `frontend-api-access` was in neither the flow list nor the no-flow list, which the planned check would itself have failed. Added to the no-flow list with its reason.
  - Checked and left: a schema file with no function body owes no unit test (recorded as a risk); the frontend's floor counts every Vitest project, feature tests included, as its coverage run does today.

- **2026-12-17T16:35+11:00, round 1 (GPT-6.2 Sol, `d0bd99f30`):** eleven blocking findings and three minor ones. All were limits of the plan, so each is fixed in the plan and none is a known issue.
  1. The ratchet refused its own later baselines (flow debt in task 5, the data-layer floor after enforcement) and refused a split, because the count of test-owing entries rose. Now: the list's header names its kinds, a kind new to the comparison is not compared, and a new test-owing entry names the entry it came `from`.
  2. The base comparison was skipped in exactly the CI jobs that need it, which check out one commit. Now: one comparison commit is defined (the merge commit's first parent), the jobs fetch it, and an unreadable one fails on a pull request.
  3. Making the check required could strand open pull requests, and the evidence window was both a prerequisite and a step. Now: the static part and the coverage part are separate tasks, a rollup job reports on every pull request event, and it becomes required only after the window and after every open pull request has a result.
  4. A suite that died with no report failed the job before the checker could skip it. Now: the runner writes each suite's final outcome to a file and retries once, and the rollup follows the checker.
  5. The file classes missed effectful top-level code and disagreed with the coverage excludes. Now: one shared inventory, a top-level statement makes a file logic, and the `contracts` HTTP trigger is dropped because that client is generated.
  6. "Unit coverage" was not what the reports hold, and a combined figure cannot show that an integration test reaches a file. Now: the figure is the package's fast suite, stated per package, and task 8 adds a separate measured-reach rule with a unit-covered, integration-uncovered control.
  7. The SQL trigger missed repositories that go through `queryDatabase`, and the reused import walk stops at support modules. Now: `*.repository.ts` and the `src/db/` helpers are triggers, the checker has its own walk through production source, and task 3 checks for misses.
  8. Matching moved lines by text let one removed line exempt many. Now: runs of three or more lines, matched once, with indentation stripped.
  9. A flow could be dropped silently, and the planning rule demanded a new functional test where an existing flow test already covers the change. Now: flows leave only through a `retired` list, and a plan names existing or new evidence.
  10. The drafted flows misdescribed bootstrap and missed three outcomes. Now: `access-bootstrap` is reworded, and `settings-inventory`, `capture-proposed-values` and `vm-setup` are added.
  11. The move's comparison needs a path mapping, and the placement check treats all of `test-kit/src` as support. Both are now in task 1.
  - Minor: the frontend counts were stale (nine feature tests, 297 test files, 622 source files) and the counting filters are now stated; the unit suffixes are listed per package; task 4 depends on task 3; BI-066 no longer says the list only shrinks.

- **2026-12-17T16:50+11:00, impact check of the round 1 fixes:**
  - Readers of the changed rules: `tasks.md` acceptance in tasks 2, 3, 4, 5, 7 and 8 was rewritten against the new rules; the proposal's impact and assumptions, the follow-up's README and BI-066 were updated. Search used: `grep -n "task [0-9]"` and `grep -n "no-drop\|only shrink\|functional test"` over the change, the follow-up and the index; every match was read.
  - Siblings: the split into a static task and a rollup task renumbered tasks 7 and 8 and added PR-G; each reference to the old numbers was updated (proposal open decisions, design risks, the follow-up README).
  - Order: the static part now holds rules 3 to 6, which need only the two lists, so they run on drafts; the coverage part holds the floor, rule 2 and changed lines.

- **2026-12-17T16:55+11:00, adversarial pass before round 2:** tried the new rules against a later task, a split and the rollup.
  - Task 8 would have failed rule 4: giving trigger files a floor raises the `floor` sums, a kind already enrolled. It now has its own kinds, `data-floor` and `integration-reach`, and rule 4 sums per kind.
  - Splitting a file that has a unit test but is under the floor made a new file with no test and no `from` to claim. The design now says that split needs a test or a `tested-by` entry.
  - A pull request could add a made-up kind to the header to escape rules 4 and 5. An unknown kind now fails.
  - The rollup passes when the coverage jobs are skipped, so the skipped-jobs fault in #913 would pass it too. Recorded as a risk; not fixed here.
  - Checked and left: a moved function of fewer than three lines counts as new code; a pull request that edits the debt list selects every suite, so a recorded figure meets a measurement before merge.

- **2026-12-17T17:40+11:00, round 2 (GPT-6.2 Sol, `636f0a583`):** ten blocking findings and two minor ones. Round 1's findings 2, 8, 9 and 11 were closed. Six of the ten were further cases of two classes round 1 had already found:
  - **The debt ratchet (findings 1 and 2).** One listed file could excuse any number of new gaps through `from`, and a file at 8 of 10 lines fell under the floor by deleting a covered line. Shared rule: gaps may move with code and may not be created. The checker cannot tell the two apart from a checked-in figure; it would need the base commit's measurement.
  - **The rollout (findings 3, 4, 5 and 10).** The static check did not run on a spec-only pull request, the evidence window ran on `main` where the pull-request rules never run, a timeout could leave no result and fail the rollup, and task 7 held steps that could only be done after its own pull request merged. Shared rule: a binding check runs wherever its rule applies, has fresh evidence for that rule, and fails only on a violation it reported.
  - The other four: class rules that disagreed with real files (6), triggers that refused a worker started by path and missed `contracts`' hand-written transport (7), a unit obligation that pooled coverage could meet with no unit test reaching the file (8), and two missing actions in the flow draft (9).

- **2026-12-17T17:45+11:00, the loop was not converging, and the design changed.** Two rounds found new cases in the same two classes, so the cases were not patched again. Both classes are removed by design:
  - The checked-in coverage figures, the per-file floor as a gate, the package totals and `from` are gone. Coverage now decides one thing: the lines a pull request writes are run by unit-level tests, over the pull request and over each new file. The gap list holds paths only, and a new file may join it only when most of its code moved out of listed files, which the diff shows. Old code's coverage is not gated; a report lists it for BI-067, and Coveralls and review see a drop.
  - The static part is its own job on every pull request. The rollup fails only on a reported violation and passes with a note in every other case. Qualifying the rollup happens on pull-request runs and is its own task with its own pull request.
  - Coverage is measured per level, so "a unit test covers it" is a measurement and not a pooled figure.
  - Rejected alternative: keep the figures and measure the base commit in the same job. It would double the slowest step of a job that is already close to its deadline under load.

- **2026-12-17T18:05+11:00, impact check of the redesign:**
  - Readers: `tasks.md` was rewritten (tasks 2, 4, 6, 7, 8 and 9 changed outcome; PR-G is now the qualification, PR-H the integration level; ten tasks). The proposal's scope, reuse reasoning, impact and assumptions, the follow-up's README and both index entries were rewritten to match. Search used: `grep -n "debt\|floor\|task [0-9]"` over the change, the follow-up and the index; every match was read, and the remaining uses of "debt" are the rejected alternative and the index's unrelated entry.
  - Siblings: the moved-lines definition is now used by two rules (written lines and gap rule 3) and is stated once, in "Written lines are covered".
  - Order: the static job is required at PR-E, before the rollup exists; the rollup's qualification no longer gates it.
  - What moved to BI-067: holding old code's coverage, and making the integration-level measures bind. Both are in its README.

- **2026-12-17T18:10+11:00, adversarial pass before round 3:** tried the new rules as someone adding code the cheap way.
  - A new helper run only by a feature test: fails the written-lines rule, because only the unit level counts.
  - An empty test beside a new file: the test must import the file, and the file's lines must run at the unit level.
  - A new file that claims a gap: needs half its lines moved out of listed files of the same kind. A file split off a listed one passes; a new repository beside an untouched listed one does not.
  - A three-line new file with one uncovered line failed at 67 percent while the same lines in an old file passed the small-change allowance. The allowance now applies to a new file too.
  - A required check with no run on a stale pull request: the static job has run on every pull request event since PR-B, and task 6 checks each open pull request has a result before the job is required.
  - Left as stated limits: an effectful `const` is declarations; a deleted test is not gated; the rollup passes when jobs are skipped.

- **2026-12-17T19:20+11:00, round 3 (GPT-6.2 Sol, `770ce5f0e`):** seven blocking findings and two minor ones. The reviewer confirmed the redesign closed the deletion case and the delivery-order problem. One case was left in each of the two classes, and five findings were separate consistency gaps. All are fixed in the plan:
  1. A split that also adds a query could inherit a gap. Rule 3 now takes only a pure move, and new rule 4 makes a pull request that writes ten or more lines in a listed SQL, route, workflow or process file add the test.
  2. Each coverage job would have judged the pull-request-wide figure on its own package. The jobs now only measure, and one checker in the rollup job applies the rule once.
  3. Activation could rest on a run from before a rule, or on a notice in place of a result. Task 6 now runs the full rule set on every open pull request merged with `main`; task 8 counts only measured runs and waits for a fresh run on each open pull request, with the owner naming any exception.
  4. `case-list.cjs compare` keys rows by file path, so it could not compare moved files. Task 1 adds a path map to it, test-first.
  5. A policy audit beside a source file met the unit-test obligation. Policy is no longer a unit kind, for the file rule or for the measurement, and reach needs a run-time import.
  6. Task 2 asked for unchanged Coveralls totals while widening what is counted. The split is now checked with the inventory unchanged, and the inventory change is a separate, recorded step.
  7. The flow draft lacked dismissing a warning. Added `review-dismiss-warning`.
  - Minor: the `request-logging` row and the BI-066 description were reworded.

- **2026-12-17T19:35+11:00, impact check of the round 3 fixes:**
  - Readers: rule 4 is read by the state table's invariant, the comparison-commit section, task 3's acceptance and mutation list, and the design's risks; each was updated. The move of the checker into the rollup job is read by tasks 4 and 7, the task map, the PR map and the "Report first" section; each was updated.
  - Siblings: search `grep -n "unit level\|unit-level\|policy"` over the change. Matches: the unit-kind rule, the level table, the written-lines rule and the `tested-by` sentence, all now on the same list of unit kinds. The proposal's "unit-level tests" wording needs no change.
  - Order: task 4 now adds the gathering job, always passing, in PR-C; task 7 turns it into the failing rollup. Task 2's steps were renumbered after the inventory step was split out.
  - Found while checking: the required checks do not ask for an up-to-date branch (read from the repository's ruleset), so a pull request can merge on a result from before a rule. Recorded as a risk with its signal and fix.

- **2026-12-17T19:40+11:00, adversarial pass on the round 3 fixes:**
  - Rule 4 against a rename of a listed repository: moved lines are not written lines, so the entry carries. Against nine lines a time: allowed, and stated as a risk.
  - A pull request spread over three packages with one suite unmeasured: that suite leaves both halves of the fraction, and the summary names it.
  - A beside test that imports only a constant from its subject: meets the static rule; the subject's written lines must still run at the unit level.
  - A draft opened before the rollup existed: marking it ready reruns CI on the current merge.
  - Nothing new found.

- **2026-12-17T19:40+11:00, the round cap.** Three rounds were the cap. Round 3 still found blocking items, so the plan was not marked ready on it. Decision: one confirmation pass limited to the seven fixes above, not an open review. If it confirms them, the plan goes ready; anything new it raises outside those fixes is recorded for the implementing task and does not hold the plan.

- **2026-12-17T20:15+11:00, confirmation pass (GPT-6.2 Sol, `fadce3d4a`):** fixes 2, 4, 5, 6 and 7 confirmed. Three fixes disagreed with another part of the plan, and each was corrected:
  - Rule 3 exempted every export, so `export default pool.query(...)` could ride a split. Only imports and re-exports of names are exempt now. Rule 4's reason said every listed file was outside the written-lines rule; it now says which are, and applies to all files listed for the two kinds.
  - An unmeasured suite both "passed the rollup" and was "left out while the rest are judged". The second is the rule: measured suites are judged, unmeasured ones are named.
  - Task 8.2 asked for a refresh only when no run existed, not when the run was on an older head. And `main` skipped the comparison rules, so a stale merge would not have turned it red. The static part now compares a push to `main` with its first parent.
  - Note taken: the gap list has one line per file and kind.
  - Checked for what these change: the static job on `main` now needs the two-commit fetch that the pull-request jobs already have (task 2's scope covers the job); nothing else reads the changed sentences.

- **2026-12-17T20:40+11:00, second confirmation (GPT-6.2 Sol, `6c0197a47`):** corrections 2 and 3 confirmed. Two sentences in `tasks.md` still disagreed with the design: task 2's passing split still exempted every export, and task 4 did not say which rule wins for a file with two triggers. Both now follow the design: only imports and re-exports of names are exempt, and a SQL, route or workflow trigger leaves a file out whatever else it does. These were the last open points; no further round was run on a two-sentence alignment.

- **2026-12-30T14:04+11:00, review round 2 of [#1653](https://github.com/MitchReyno/InvenTree-Importer/pull/1653) (a separate Claude Opus 5.6 reviewer, `1679762dc`), the first to cover the removal of task 8.** One blocking finding and three small ones, all in this plan and all fixed. Round 1 covered only the guides.
  - Blocking: the plan gave two answers on when the Coverage job fails. "When the Coverage job fails" in the design is now the one list, and the goals, the job's result, the failure behaviour and task 7 agree with it.
  - The survey before a coverage report binds was modelled on task 6's local one, which cannot measure the integration level. It now reads the Coverage job's report from CI runs, in the design, task 9 and BI-067.
  - Task 7's acceptance and the proposal's Coveralls row still spoke of the Coverage result as a required check.
  - Found while fixing, against `exitCode` in `tooling/test-coverage/collect.cjs` and the job in `ci.yml`: the list also left out a failed download, a `TEST_COVERAGE_KINDS` word that names no kind, a report from a kind that is switched off, and a checker that could not run. All four are added.
  - Impact check and adversarial pass (by the author): searched the change and BI-067 for every sentence that says when the job, the rollup or the coverage part fails or passes. Left as they are: task 11's acceptance, which lists what task 11 built and is still true, and the design's rejected options and CI checks, which agree with the list. Tried each `exitCode` branch and each step of the job against the list, looking for a failure it leaves out. After the four additions only the setup steps are left, such as the checkout, which can fail any job.

- **2026-12-30T14:11+11:00, review round 3 of #1653 (the same reviewer, `6dde8fdd9`).** Nothing blocking, and the list of what makes the Coverage job fail was confirmed complete. One minor finding, fixed: the design's paragraph on a rule added later had come to cover only coverage rules, so it now says a static rule is surveyed as in step 3. Only the author has checked this fix.
  - Impact check and adversarial pass (by the author): the paragraph's other readers are task 9 and BI-067's README, which concern only the coverage measures and still agree. Tried it for one rule of each kind: the static survey needs no coverage, and the CI survey reads reports that exist only there. Nothing else to change.

## Implementation

### Task 1, PR-A: tests beside source in the small packages

- **2026-12-17T15:40+11:00, what was built and where it departs from the plan.**
  - The shared suffix rules are a new module, `tooling/test-placement/test-kind.cjs`. `intake-kind.cjs` and `intake-rules.cjs` are unchanged: the intake launcher, the intake guard and the speed report still read the intake kinds from them, so the intake server's behaviour does not change.
  - Every Node package now goes through one path in `check.cjs`. The directory rules (`unknown-tier`, `unit-outside-local`, the `legacyLayout` switch) are removed with their tests. A test under a retired directory such as `tests/unit/local/` is `legacy-location`, and a suffix the package has no kind for is `unknown-kind`.
  - A unit project takes every test file that names no kind (`policy`, `contract`, `deep`, `integration`, `functional`), in every package. So a file whose kind the package lacks is in no project: the placement check and the collection check both report it, and it does not run as a unit test.
  - The comparator's path map is a second file, `--paths`, beside `--mapping`. Each old path must be a file of the old list, so a package's lists are compared whole: `contracts` with its deep list appended, `test-kit` with the built-in runner's list appended. A mapping still names files by their old paths.
  - Five validator tests whose one subject is `validate` in `index.ts` were renamed for it (`index.validation-*.contract.test.ts`). The others kept their names where they cover several modules.
  - Only `contracts` keeps a test under `tests/` (`tests/generate/client-policy-generation.contract.test.ts`, whose subject is `scripts/generate.cjs`), so only it has a `tests/placement.json`. `test-kit` no longer has a `tests/` directory.
  - Consumers of the old paths found in step 1.1 and changed: the three `vitest.config.ts` coverage excludes, `test-kit`'s two scripts that name `owned.test.ts`, root `lint:tests`, the root ESLint config (the unit-file list, the tests left out of the source rules, and a parser for the moved tests), `tooling/test-budgets/report.cjs` and `allow.json`, the app image's ignore file (the three packages' tests stay out of the image, as the intake server's do), fixtures in `.github/scripts/test_ci_paths.py` and `test_shard_report.py`, and the tooling tests that modelled the directory layout. No workflow names the old directories. The unused-code check and `ci_paths.py` needed no change.

- **2026-12-17T15:40+11:00, pre-review impact check and adversarial pass (made by the author, on the working tree before the first commit).**
  - Readers of the changed rules: `check.cjs` (all four packages), `guard.mjs` (built-in runner file matching), `eslint.mjs` and the root ESLint config, `node-projects.cjs` (Vitest projects, the collection check, the speed report's project list), `report.cjs`. Each was read and its tests run.
  - Siblings, by search: `grep -rln "tests/unit/local\|tests/policy/local\|tests/contract/local\|tests/integration/local\|tests/functional/local\|tests/{unit,policy}\|tests/\*/local"` over the repository outside `node_modules` and the archive. Every match in code, scripts, CI fixtures and the current guides was updated. Left as they are: other changes' plans and notes under `openspec/changes/`, `docs/tech-debt.md` (an intake path that predates the intake move), and fixtures that name a retired path on purpose (the `legacy-location` and `unclassified` cases, and the comparator's "old path" examples).
  - Probes, each added to the tree, checked and removed: a unit test in `test-kit/src` importing `./io.ts` and `node:child_process` (reported as `unit-imports-effectful-support`, and ESLint flags the import through the `lint:tests` glob); a test under `contracts/tests/unit/local/` (`legacy-location` and `unlisted-tests-file`); `contracts/src/x.functional.test.ts` and `media-decoder/src/x.deep.test.ts` (`unknown-kind`, `uncollected-test`, and the collection check names both); an unlisted test in `test-kit/tests/app/` (`unlisted-tests-file`).
  - Tried against the comparator: a moved file with no map (differs), a dropped case, a doubled case, two old files onto one path, a map naming a file the old list lacks, a map that is not paths, a mapping entry and an added case on a moved file. The added case on a moved file was found broken (the mapping was looked up under the old path after the rows had moved) and fixed, with a test.
  - Found and fixed in the pass: the readability lint could not parse the moved tests (no parser reached them); a unit project would have run a file whose suffix named a kind the package lacks.
  - Not changed, by decision: the intake server's own rules, scripts and projects.

- **2026-12-17T15:59+11:00, review round 1 (GPT-6.2 Sol, `8e286a110`).** Bar: a finding blocks only when this repository, CI or a planned task hits it; wording, speed and weak-test findings do not block.
  - Blocking, fixed: the decoder image (`intake-server/media-image/Dockerfile`) copies `contracts/src` and `media-decoder/src`, so it would have carried 57 test files. It now has its own ignore file, which the build script stages beside the Dockerfile; the documented `docker buildx build -f` command reads the same file. A tooling test holds every Dockerfile that copies a package's `src` to an ignore file that leaves its tests out. Checked by building the image: no `.test.ts` file inside, 83 source files.
  - Blocking, fixed: `validation-issues.contract.test.ts` calls `validate` and `validationIssues` from `index.ts`, so it is now `index.validation-issues.contract.test.ts`.
  - Non-blocking, fixed: a path map could send two old files to one path, where a doubled case of one could stand in for a dropped case of the other. The comparator now refuses a map under which two files of the old list end at one path.
  - Non-blocking, fixed: three wording points in the root guide, the test kit's guide and its README.

- **2026-12-17T15:59+11:00, impact check and adversarial pass on the round 1 fixes (by the author).**
  - Readers of the decoder ignore file: `build-media-image.cjs` (CI's intake shards and the dev launcher call it) and the documented build command. The probe image has its own Dockerfile, which copies no package source.
  - Siblings, by search: `grep -rn "contracts/src\|media-decoder/src\|test-kit/src"` over Dockerfiles, ignore files, scripts, workflows and configuration. Images: the app image (already excluded its tests) and the decoder image (now does); the media-resource fixture copies one probe file. Other matches are lint roots, the dev launcher's watch roots and the unused-code roots, which read test files in `intake-server/src` the same way already.
  - The dev launcher rebuilds the decoder image when a file under `contracts/src` or `media-decoder/src` changes, a test included. The rebuild now finds every layer cached, so this was left as it is.
  - Tried against the collision rule: two mapped files onto one path, and a mapped file onto a path an unmapped old file keeps. Both refused. A map that swaps two files' paths is still accepted, since no two files end at one path.
  - The rename: nothing else names the file (searched for `validation-issues.contract`). The case lists are still equal under the updated map.
  - Nothing new found.

- **2026-12-17T16:12+11:00, review round 2 (GPT-6.2 Sol, `1ca5119d6`).** The round 1 fixes were confirmed: both build routes read the decoder's ignore file, and the collision rule holds.
  - Blocking, fixed: `validation-left-out.contract.test.ts` asserts on `validate` and `validationIssues` from `index.ts` and uses `validation-schemas.ts` only to set up the case, so it is now `index.validation-left-out.contract.test.ts`.
  - This is the second round to find a test named for the wrong subject. The shared rule is the first placement rule: a test with one subject is named for that module. Instead of fixing one more file, every moved test was listed with the source modules it imports at run time and compared with its name. The tests whose name matches no sibling module were each read: `agent-sessions`, `contracts`, `forward-fields`, `validation-equivalence.deep`, `testing/testing-builders` and `owned-cleanup` assert on several modules and keep their own names under the second rule; `client-policy-generation` tests a script and is registered. No other file needed a rename. The rule needs judgment about which import is the subject, so the tooling does not check it; task 2's checker reads the name of the test beside a file.
  - Non-blocking, fixed: with both `--mapping` and `--paths`, a mapping keyed by a moved file's new path could claim the moved row. The comparator now refuses that key and names the old path.
  - Non-blocking, fixed: the unit project globs and the suffix rule disagreed on `.functional.serial.test.ts` outside the intake server. The list of named suffixes is now in `test-kind.cjs` and the globs read it, so such a file is in no project.
  - Non-blocking, fixed: the image test now finds every tracked Dockerfile, and pins which ones copy source with tests beside it.

- **2026-12-17T16:12+11:00, impact check and adversarial pass on the round 2 fixes (by the author).**
  - Readers of the unit globs: the three `vitest.config.ts` files, the collection check, the static check's collectors and the speed report. The case lists were recorded again with the new globs and are equal for all three packages; the collection check passes.
  - Siblings: the ESLint file list and the `lint:tests` script keep their own glob, which treats a `.functional.serial` file as a unit file. That is the stricter reading and no such file exists, so they were left.
  - The new-path key rule: tried a drop entry keyed by the new path (refused), the same entry keyed by the old path (applied), and a swap of two paths, where each key is also an old path and is read as one.
  - The Dockerfile discovery: six tracked Dockerfiles; two copy a package's `src` that holds tests, and the test pins those two, so a third fails it until its ignore file is added.
  - Nothing new found.

- **2026-12-17T16:24+11:00, review round 3 (GPT-6.2 Sol, `84a791df6`).** The round 2 fixes were confirmed: the globs collect the same files, a swap of two paths is read correctly, and the image test sees every source copy.
  - Blocking, fixed: `records-stock.contract.test.ts` calls `projectRecords` and asserts on what it returns, so its subject is `records-projection.ts`, not the `records-stock.ts` it reaches through it. It is now `records-projection.stock.contract.test.ts`.
  - **The loop was not converging on this class.** Rounds 1, 2 and 3 each found one more test named for a module other than its subject. The shared rule is the definition in the intake guide: the subject is the module whose exported behaviour the cases call and assert on. The round 2 sweep compared names with import paths, which a re-export through `index.ts` hides. This time a script resolved, with the type checker, the module that defines every name each of the 67 moved tests uses and every contract each one validates, and the rule was applied to that table. Two more files changed: `records-proposed` calls only `projectRecords` (it passes the commands a projection returned to `applyRecordChange` once, to check that they apply) and is now `records-projection.proposed.contract.test.ts`; `processing.stage-outputs` validates contracts of `sessions.ts`, `processing.ts` and `match-outcome.ts`, so it has several subjects and takes its own name back, `stage-outputs.contract.test.ts`. Every other test names a module it calls or whose contracts it validates, or has several subjects and keeps its own name. The table is on the pull request.
  - Non-blocking, fixed: the named suffix is `functional.serial`, not `serial`, so a bare `.serial.test.ts` is a unit file to the projects and to the check alike.
  - Non-blocking, fixed: a `--paths` or `--mapping` file that holds `null` is refused; it used to read as no file given.
  - Non-blocking, fixed: the image test pins the source trees each Dockerfile copies, so a copy its parser stops recognising fails the test.

- **2026-12-17T16:24+11:00, impact check and adversarial pass on the round 3 fixes (by the author).**
  - The three renames: nothing else names the files (searched for each name in code, configuration and docs). Case lists recorded again: equal for all three packages under the updated map.
  - Readers of `NAMED_SUFFIXES`: only the unit globs. A `.functional.serial` file outside the intake server is still in no project; a bare `.serial` file is a unit file in both places.
  - Readers of the comparator's command: this change's comparisons and the tooling tests. A map file holding `null`, for either flag, exits 2; an absent flag still compares without a map.
  - Tried removing one copied source from the pinned list by hand: the image test failed, naming the difference. It first failed for real, on `test-kit/src` in the app image, which the app's ignore file already covers.
  - Nothing new found.

- **2026-12-17T16:33+11:00, review round 4, a confirmation round (GPT-6.2 Sol, `3c37a5c00`).** No blocking finding. The three renames, the suffix and map-file fixes and the resolution of the merge conflict with `main` were confirmed. Two non-blocking points were fixed afterwards, in a commit no round reviewed: a map file holding any JSON value that is not an object (`false`, a list) is now refused like `null`, with a test for each; and the round 3 note about `applyRecordChange` was corrected.

### Task 2, PR-B: the checker, the gap list and coverage by level

- **2026-12-17T17:30+11:00, what step 2.1 confirmed.**
  - Every suite's lcov names a file by its path inside the package (`SF:src/x.ts`), which the checker joins to the package directory.
  - With the shared include, a file no test loads appears with no line run: the media decoder's `src/decoder-main.ts` is 0 of 76 lines.
  - A two-commit clone of a merge commit reads `HEAD^1`, shows its files and diffs against it. This was tried on a local clone; the pull request's first CI run is the real check (step 2.10).
  - Coveralls already takes one upload per flag from this workflow, so a flag per suite and level uses the same mechanism. Whether its totals for a build match the runner's is read from the first CI run.
  - The session that owns `add-test-coverage` was sent the new report paths, the new flags and the shared inventory. It was offline, so the message is queued, not confirmed read.
- **2026-12-17T17:30+11:00, step 2.2: what the split costs.** Each suite ran whole, then by level, three times each on one machine. Mean seconds whole against the two levels added together: frontend 150 against 141, contracts 27 against 25, intake server 40 against 46, media decoder 13 against 17, test kit 1 against 1. The split adds at most a few seconds a suite. One of the three whole frontend runs failed a test under coverage, which the guide already says can happen.
  - Files whose figures differed between runs of the same kind: the intake server's `src/media/blobs/store-binding.ts` (28 or 30 of 33 lines), and the frontend's `src/components/review/records/RecordsStage.tsx` (161 or 164 of 172 branches) and `src/context/ConfirmationContext.tsx` (6 or 7 of 7 lines). The other three suites gave the same figures every run. A rule on a file's exact figure would flake on these three; the report's thresholds are far from them.
- **2026-12-17T17:30+11:00, totals before and after each step.** Lines covered over lines found.

  | Suite         | One run, before        | By level, merged | With the shared inventory |
  | ------------- | ---------------------- | ---------------- | ------------------------- |
  | frontend      | 18402/20305, 597 files | the same         | 18383/20286, 596 files    |
  | contracts     | 3223/3617, 70 files    | the same         | the same                  |
  | test-kit      | 251/279, 9 files       | the same         | the same                  |
  | media-decoder | 1094/1159, 12 files    | the same         | 1094/1235, 13 files       |
  | intake-server | 10029/28193, 496 files | the same         | 10029/34744, 655 files    |

  - The merged figure counts a line once and as covered when either level ran it. It equals the whole run's for lines, functions and branches in every suite, within the run-to-run difference of the three files above.
  - The inventory adds the files no test loads: one in the media decoder and 159 in the intake server, whose line figure goes from 35.6 to 28.9 percent. It removes the frontend's generated `src/theme/generated/tokens.ts`. Contracts and the test kit already loaded every file.
- **2026-12-17T17:30+11:00, the first gap list.** 1277 logic files, 360 with a unit test, 917 entries: intake server 544, frontend 328, contracts 36, media decoder 7, test kit 2. For 871 there is no test beside the file. For 46 the only test beside it is not a unit test of its package (a policy, integration or functional test, or a frontend feature test). None fails only on reach. The plan gave no estimate to compare with. A run takes about 1.2 seconds.
- **2026-12-17T17:30+11:00, departures from the plan.**
  - `contracts/src/capture-stock.ts` is logic: it declares 23 functions. The plan named it as the example of a declarations file. The shape the plan meant, a schema built by a call that takes callbacks, is tested as a made-up file, and the design's sentence is corrected.
  - The frontend's coverage config does not import the shared inventory. The image that builds the UI copies only `frontend/` and the packages it imports, so a config that imported `tooling/` would fail the image build. It keeps literal globs, and a tooling test holds them, and its six projects' globs, equal to the shared modules. The four Node configs import it.
  - The class rule also counts `export default` of a function, arrow function or class, and a `const` initialized by a class expression, as logic. The design named function and arrow initializers only.
  - The inventory leaves out the frontend's `.d.ts` files and `src/theme/generated/`, besides what the frontend's coverage config already left out.
  - The coverage command starts Vitest itself, once for each suite and level. The `COVERAGE_DIR` clause is gone from the four `test` scripts, and so is the frontend's `test:coverage` script. Rejected: two more scripts in each package, which the collection check would count as running each file twice. So the test kit's `src/owned.test.ts`, on the built-in runner, no longer runs under `pnpm coverage`; it was never measured. `tooling/tests/direct-runner-calls.test.mjs` exempts the runner with that reason, and a test holds each suite's measured projects equal to its projects in `node-projects.cjs`.
  - The Coveralls flags are now `<suite>-<level>`, ten of them. The old five flags get no new upload and are no longer carried forward.
  - Mutation 3 of the design's verification (a hand-added entry) cannot fail on this branch: the comparison commit has no gap list, so the first list is written whole. It was run in a clone whose comparison holds the list; see the verification record in the pull request.
- **2026-12-17T17:30+11:00, pre-review impact check and adversarial pass (made by the author, on the working tree before the first commit).**
  - Readers of what changed, found with `grep -rn "COVERAGE_DIR\|test:coverage\|lcov.info"` over the repository outside `node_modules`: the runner, its test, `coverage.yml` (ten uploads and the carried-forward list), root and frontend `TESTING.md`, the collection check's tests (they keep the clause as an argument the check still accepts) and the `add-test-coverage` plan, which is another change's record and is left as written.
  - Found and fixed: a tooling test asserted that this repository has no violation at all. That test runs in the required `Test / Packages and tooling` job, so any pull request that added a logic file without a test, or a test for a listed file without `--update`, would have failed a required check while the plan says the rule only reports. The test now holds only the list's format and known kinds.
  - Found and fixed: the test that only the launcher starts a runner on the Node packages failed on the new coverage runner. It is exempted with its reason, above.
  - Tried: the job on a pull request that changes only a plan, and on a draft. The job has no condition and its caller in `ci.yml` has none, which a test holds; `test_changes_code.py` already refuses the word that would add a draft condition to `lint.yml`.
  - Tried: a change to the gap list alone. Path selection runs both test jobs for it, since a tooling test reads the list.
  - Tried: the three mutations on this repository, restoring from a copy: a new logic file with no test (reported), a test beside it that does not import it (reported, and the control that imports it passes), a hand-added entry (see the departure above).
  - Not covered: Coveralls' own totals, and the first-parent comparison on a real pull request merge commit. Both are step 2.10.
- **2026-12-17T18:20+11:00, CI on the draft (`4756701ca`), step 2.10 in part.** `Lint / Test obligations` ran on the draft pull request's merge commit, read its first parent (no `comparison-unreadable`), and printed `1277 logic files, 360 with a unit test, 917 gap entries` with no violation. The Coveralls half waits for the ready pull request's coverage jobs.
- **2026-12-17T18:25+11:00, review round 1 (GPT-6.2 Sol, `4756701ca`).** Bar: a finding blocks only when this repository, CI or a planned task hits it; wording, speed and weak tests do not. The reviewer marked nine findings blocking and one minor.
  - Fixed: (1) one removal justified a gap entry in each of two new files, because each candidate was matched on its own. The candidates of a kind now share one change's removed lines, in the list's order, and a file that is not a move gives its lines back. (3) A header with no kinds passed, and as a comparison commit it would have let any new file be listed. The header must now name every kind the checker knows. (4) The move check read a file's code lines with a bare scanner, which took `/*` inside a regular expression for a comment and stopped seeing the code after it. It now takes tokens from the parsed tree. (5) A `.test.tsx` file in a Node package, which no project collects, counted as a unit test. A file nothing runs now has no level. (7) A source file that does not parse threw before `--report-only` applied, so the reporting job would fail on a draft with an unfinished edit. The command now names the file, writes the summary and exits 0 when it only reports. (10) The guide said every coverage config reads the inventory; it now says the frontend repeats the globs under a test.
  - Findings 1, 2 and 4 are one class, move matching, as the reviewer said. The shared rule is in the guide's rule 3 and each case has a test.
  - Not fixed, with the reason, and recorded under the design's risks: (2) a moved piece under three lines does not carry its gap; the threshold is the plan's, and the cost is one small test. (6) A plain `import` used only in a type position counts as reach; reach was never proof of use, and reading every test through the transform is out of proportion. (8) The reporting job is skipped when `Changed paths` fails; that job is required, so the pull request is already blocked.
  - Kept on purpose: (9) a tooling test still fails on a malformed live gap list or an unknown kind. A list that cannot be read stops the report for every pull request, so the change that breaks it should fail. The guide now says the bare command exits 1 and CI adds `--report-only`.
- **2026-12-17T18:30+11:00, impact check and adversarial pass on the round 1 fixes (by the author).**
  - Readers of what changed, by `grep -rn "movedLines\|moveMatcher\|projectOfTest\|isUnitLevelTest\|writtenCodeLines"` over `tooling/`: `check.cjs` (the only caller of the matcher), `obligations.cjs` (reads `isUnitLevelTest`; a null project is not in any level, so the file is "not a unit test of its package"), and the tests. `movedLines` stays as the one-file form the tests use.
  - Siblings: `check()` and `--update` both go through `allowedAmong`, so they cannot disagree on which file a removal carries. The frontend takes its level from its own globs and was not affected by fix 5.
  - Order: `--update` asks about every unmet file and `check()` about the listed ones. Tried: two copies with only the later one listed by hand (allowed: one destination), both listed (the later refused), and a file that sorts first, matches the run and adds a function (refused, and the real move after it still carries).
  - Tried the new tests against their fixes undone, restoring from copies: making `release()` do nothing fails the give-back test, and a matcher per candidate fails the two-copies test.
  - The repository still reports 1277, 360 and 917 with no violation; the header rule holds on the checked-in list.
- **2026-12-17T19:05+11:00, review round 2 (GPT-6.2 Sol, `b6729d92c`).** The six round 1 fixes were confirmed. Two blocking findings, both in the class round 1 found, move matching: (1) the token walk counted a JSDoc comment as code, so adding one to a moved function stopped the move; (2) two listed files that share a helper, renamed together, could have the first-sorted take the other's removed lines, leaving a rename without its gap.
- **2026-12-17T19:05+11:00, the loop was not converging on move matching, and that step's design changed.** Two rounds found new cases of one class, so the cases were not patched one at a time. The rule they share: a removed line counts for one new file, and a file that only moved always carries its gap. The cause was one greedy pass doing two jobs. Now `carriedFiles` in `moved.cjs` is one pure function with the rule in it: a new file whose whole text is a deleted listed file's is paired with that file first, one to one, and only what is left is matched run by run. The rule is tested directly by a seeded test of 300 generated sets of files that share helpers (every rename carried; one file more than there are removals leaves exactly one out; several copies of one removed run carry once), beside a regression for each case found. JSDoc nodes are skipped in the walk.
- **2026-12-17T19:10+11:00, impact check and adversarial pass on the round 2 fixes (by the author).**
  - Readers, by `grep -rn "removedRuns\|carriedFiles\|moveMatcher"` over `tooling/`: `removedRuns` now returns the runs by file and `check.cjs` is its only caller; `moveMatcher` is used only inside `moved.cjs`.
  - What the pairing newly lets through: a renamed file carries its gap even when it is under three lines. That is a rename, which the plan carries. A new file equal to a listed file that was only edited, not deleted, is not paired and goes through run matching.
  - Tried: both sort orders of the two-rename case with either file holding the extra constant; a JSDoc and a line comment on a moved function; the pairing and the JSDoc skip each undone from a copy (the two-rename test and the comment test fail).
  - Known weak spot: with the pairing undone the seeded test still passes, because its files match as whole runs. It holds the once-only rule; the two-rename regression holds the pairing.
- **2026-12-17T19:50+11:00, review round 3 (GPT-6.2 Sol, `b3956ae3c`), the cap.** The round 2 fixes were confirmed. Two more blocking findings in the same class, move matching, both wrong in the safe direction (a test is asked for that the rule does not require): (1) two renamed files that share a helper and each have an import rewritten skip the whole-text pairing and compete as before; (2) a comment added inside a moved function splits its run. Two minor: (3) `diff.noprefix` in a developer's Git configuration hid every removed run; (4) whole-text pairing ignores indentation inside a template literal.
  - Decision at the cap: the cause of 1 and 2 is one thing, matching raw text when the rule is about code. So matching now reads only code on both sides: a new file's code lines come from the parser, a deleted file's from the parser on its old text, and an edited file's removed runs drop blank and comment lines. Pairing a rename compares code with code, so rewritten imports and new comments do not matter. (3) is fixed with explicit prefixes. (4) is recorded under the design's risks.
  - One narrow confirmation round follows. A further move-matching case that only asks for a test too many is recorded as a limit for task 6, which is the task that makes the check fail, and does not hold this pull request: the job only reports.
- **2026-12-17T19:55+11:00, impact check and adversarial pass on the round 3 fixes (by the author).**
  - Readers, by `grep -rn "carriedFiles\|isCommentOrBlank\|codeOf\|removalOf"` over `tooling/`: `check.cjs` only, and the tests. `check()` and `--update` still share `allowedAmong`.
  - What code-only matching newly lets through: a new file may add any comment, import or re-export of names, which rule 3 already exempted. A run of three code lines that had comments between them now counts as one run, on both sides alike.
  - Tried: the split-that-adds-code cases (function, `export default`, a constant) are still reported; the two-rename case with rewritten imports in both orders; a comment and a blank line inside a moved function; the pairing undone from a copy fails the two-rename test.
- **2026-12-17T20:30+11:00, confirmation round (GPT-6.2 Sol, `e33d554f0`).** The round 3 fixes were confirmed, and the documented exemptions were probed and held (side-effect imports, `export * from`, `export { x as default }`; a new `export default` call is still reported; a two-line split is refused and a two-line rename carries). One blocking finding: in a listed file that was edited, a function inside a block comment could be removed and written out in a new file, and its lines counted as moved, because removed lines of an edited file were told from comments by how they start. One minor: a trailing comment dropped from a moved line, or code taken from both sides of a re-export that stays, asks for a test the rule does not need.
  - Fixed: `removedRuns` keeps each removed line's number, and the parser reads the file's text at the comparison to say which of them were code. The by-eye rule is gone, so both sides use one definition of code. The minor cases are recorded under the design's risks as limits for task 6.
  - Impact check: `removedRuns` has one caller, `removalOf`; nothing else read the removed lines as plain text. A comparison file that does not parse now stops the command with its name, as a tree file does. Undoing the filter from a copy fails the new test.
- **2026-12-17T21:00+11:00, confirmation of that fix (GPT-6.2 Sol, `b54abc1ed`), and the end of the loop.** The fix was confirmed: the commented example is refused, a real move across hunks carries, deleted and missing comparison files are handled. Three follow-ons, all about the new line numbering or one sentence: Git can add context rows between hunks when `diff.interHunkContext` is set, which shifted the count; the parser breaks a line at U+2028 where Git does not; and the design said every listed limit ends in a test, which is not so for a re-indented template literal. Fixed: the diff is asked for no inter-hunk context and context rows are counted, code lines are numbered by line feeds as Git numbers them, and the sentence is corrected. A regression covers the separator case.
  - The loop stops here. It ran three rounds and three confirmations against a cap of three rounds; rounds 1 to 3 each found move-matching cases, which the two design changes above answered, and the last two confirmations found only consequences of the fix before. The job reports and fails nothing, and task 6 qualifies the rule on real pull requests before anything fails on it. These last three fixes were not reviewed again.

### Task 11, PR-I: coverage in the test jobs

- **2026-12-17T19:30+11:00, a note on the times above.** The review entries under task 2 stamped 19:05 to 21:00 run ahead of the clock: #991 merged at 18:58. They were written in order, and the order is right; the times are not.

- **Task 2's two open steps, done before this task started.** 2.10: #991's CI run on `223c3e3a6` was read. `Lint / Test obligations` found the comparison commit as the first parent, rule 3 ran, and the summary showed 1277 logic files, 360 with a unit test and 917 gap entries with no violation. The ten Coveralls uploads were accepted and the build closed at the runner's merged total, 33043 of 60238 lines. One surprise: `Coverage / Intake packages` marked the intake server's unit level failed, from `raw-output.test.ts`, which also fails under coverage on `main`; filed as #994. 2.11: the four sessions with an active change were told that the check reports now and what task 6 will fail on.

- **How often tests fail only when measured.** Read from the last 57 `coverage-main.yml` runs: the frontend failed in none. The intake packages failed in most, always in the same file, `raw-output.test.ts`, and in six of its cases: a long turn's gap marker and totals (24 runs), a line one byte over the head (14), a 70 KiB first line (12), an opening frame over the step limit (8), an opening image echo (6) and escaped tool output in the tail (1). No other test failed. So one fix makes the required unit job safe to measure.

- **#994's cause and fix.** `RawOutputRecorder.finalize` stops inspecting frames 500 ms after it starts and leaves size markers. The six cases finalize hundreds to thousands of lines on the real clock, which passes 500 ms on a slow runner. They now hold the monotonic clock still, with the file's existing `useClock` pattern. Shown by making the clock in those cases run forty times fast: exactly the six fail, with the fix otherwise unchanged; restored from a copy.

- **`test:unit` changed meaning in three packages.** It was "the fast tests": unit, contract and policy in `contracts`, unit and policy in `media-decoder`. It is now the unit level, and `test:other` holds the rest, so the packages job runs the two in place of `test`. The elapsed gate `<package> test:unit` keeps its name and is measured again.

- **The frontend's component and feature projects no longer share a run.** Each project is its own run, which costs one more Vitest start and gives each level its own report without filtering.

- **Figures before and after, measured locally.** `contracts`, `test-kit` and `media-decoder` are unchanged to the line: 3222 of 3617, 251 of 279 and 1094 of 1235 over both levels. The frontend's unit level merged from its three parts is 18075 of 20286 lines and 5214 of 5969 functions, the same as the level run whole. Branches are 15399 of 18028 merged against 15402 whole: the three are on line 125 of `RecordsStage.tsx`, which none of the three parts reports as hit, so a project measured alone reports them differently and the merge adds nothing wrong. The intake server's figures moved only with `main`.

- **A report with summary records only merges to nothing.** The merge rebuilds each file from its `DA`, `FN` and `BRDA` records, which is what Vitest writes. A hand-written fixture with only `LF` and `LH` lines has no lines to merge; the collector's tests use line records.

- **2026-12-17T19:35+11:00, adversarial pass before review round 1 (by the author).** What the change does: a switch in five configs; level scripts in three packages; one run per frontend project in CI; a table of runs, a merge, a collector and a local command; four measuring jobs and one gathering job; two workflows deleted; six tests given a still clock.
  - The collector, run by hand on real reports: every job passed and every part present exits 0; a part moved away with its job passed exits 1, names the part and removes the level's stale merged report; a job failed or cancelled with its part missing exits 0 and marks the level; a skipped job's levels are listed as not run. A function name with a comma merges whole.
  - The switch: unset and empty both leave a run unmeasured. The directory is never emptied, so two runs given the same directory would overwrite each other's report; the table gives each run its own part, and a test holds the parts distinct.
  - The scripts: each level script's projects equal the level's, every project is in one level or named as not measured, and the collection check still finds every file run once. `test` in each package still runs what the two level scripts run together. `media-decoder`'s policy test left `test:unit`; its guide said `test:unit` ran it, now corrected.
  - The workflows: the timer runs its commands through a shell, so the variables written before `pnpm` in the packages job reach the run. A failed unit step stops the job before the other-level steps, so that level has no part; the job's result is failure, so the Coverage job reports it and passes. A reusable workflow that is skipped gives an empty result, read as skipped. A frontend project declared empty would never write its part; a test now fails if one is declared.
  - Not provable locally: that `hashFiles` sees an untracked report, that artifacts merge into one tree, and the Coveralls build. Task 11.7 reads them on the first CI run.
  - Found and fixed in the pass: the stale `frontend component and feature` gate key, the media decoder guide's line, and the design's claim that a test holds merged parts equal to a whole run, which was measured, not tested.

- **2026-12-17T19:40+11:00, review round 1 (GPT-6.2 Sol, `7c78e259a`).** Five blocking findings and two minor. None was a test file run twice or not at all, and no measuring step was wrong.
  1. A result the reusable workflow failed to hand on would be empty, and the collector read empty as a skip, so a passing job with a missing report would show as "not run". The reviewer cites reports of `jobs.<id>.result` coming back empty in workflow outputs. Fixed in the collector, not by trusting either reading: the Coverage job now passes each group's changed-paths selection, a selected job with no result is `unknown` and fails the job, and a report from a job said not to have run fails it too. If the hand-off does not work on GitHub, the first CI run fails loudly, and the result is then read another way.
  2. A failed coverage upload would fail a required test job. The four uploads and the gathered-report upload are now best effort.
  3. A level whose tests failed was still uploaded to Coveralls, against the design's own meaning of measured. The collector now writes one verdict for each level, and each upload step reads it. This also removed the `hashFiles` check, which could not be proved locally.
  4. The frontend guide still described component and feature as one run. Fixed.
  5. `add-test-coverage` task 4 still told its implementer to set `COVERAGE_DIR` and add coverage shards in its acceptance, verification and steps. Rewritten, with its design's second step marked superseded.
  6. Minor, recorded as a deferred limit in the design: a rerun that writes no report can leave an earlier attempt's artifact to be gathered. After fix 3 such a level is never uploaded.
  7. Minor, fixed: the test helper took its hook type by position; it now imports `TestHooks`.

- **2026-12-17T19:50+11:00, impact check and adversarial pass on the round 1 fixes (by the author).**
  - Readers of what changed, by `git grep -n "JOBS\|parseArguments\|exitCode\|collectLevel"` over `tooling/`: `JOBS` became objects with a name and a group, read only by the collector and the coverage tests; `collectLevel` gained `found`, read by `collect`; `exitCode` is called by the collector's `main` and by `run.cjs`, whose outcomes are only passed or failed, so the two new failures cannot arise locally.
  - Siblings: the same best-effort rule now holds for all five coverage uploads. The test jobs' older `test-speed-…` uploads are not best effort; they predate this change and are left alone.
  - Order: the collector appends the verdicts before it returns its exit code, and the upload steps run on `!cancelled()`, so a disagreement in one level does not stop another level's upload.
  - What the selection rule newly refuses: a selected job reported as skipped. Each measuring job runs exactly when its group is selected and the pull request is not a draft, and the Coverage job skips itself on a draft; a test holds each job's condition and each group's input to that.
  - Tried on the real reports: every job passed exits 0 with ten `true` verdicts; an empty result for a selected job exits 1 and names it; a skipped job whose parts are present exits 1; a failed job writes `false` for its levels.

- **2026-12-17T19:58+11:00, review round 2 (GPT-6.2 Sol, `86284d908`).** Every round 1 fix was confirmed, and the reviewer read the hyphenated step outputs, step-level `continue-on-error`, the merged artifact layout and `!cancelled()` against GitHub's documentation without objection. Three findings:
  1. A report cut short by a failed download could be uploaded as measured: the collector took a part as soon as it held one whole record, and the download step is allowed to fail. This is the class round 1 found in finding 3, a level uploaded that was not a whole, passed measurement.
  2. The switch measures whatever run it is set on, so `TEST_COVERAGE_DIR` on a package's `test` script writes one report for both levels, and `--coverage` measures with the variable unset.
  3. `add-test-coverage`'s design still gave the separate jobs as the current design and told a maintainer to delete `coverage-main.yml` to withdraw.

- **2026-12-17T20:00+11:00, two rounds found the same class, so the rule is stated and tested, not patched case by case.** The rule: a level is uploaded only when its job passed, every part is whole and the parts were all downloaded. It lives in `measured` and `uploadOutputs` in the collector. A part that ends inside a record now counts as missing, and the Coverage job tells the collector how the download went: when it failed, no level is uploaded and the job fails. One table-driven test runs each damaged case through the collector and checks the verdict.
  - Finding 2 is not fixed, by the bar: CI and `pnpm coverage` set the variable only on one-level runs, which a test holds, and a mixed report harms nothing unless it is copied into a part's directory by hand. The guide now says the variable does not choose the tests, and the design records the limit and why refusing it was rejected.
  - Finding 3 is fixed: both superseded sections carry a banner, and the withdrawal instructions describe the workflow as it is.

- **2026-12-17T20:01+11:00, impact check and adversarial pass on the round 2 fixes (by the author).**
  - Readers, by `git grep -n "readPart\|endsMidRecord\|uploadOutputs\|downloaded"` over `tooling/`: `readPart` is called only by `collectLevel`; `uploadOutputs` only by the collector's `main` and the tests; `run.cjs` does not pass `--download`, and the default is a successful download, so the local command is unchanged.
  - What the whole-report rule newly refuses: a report whose last record is unfinished. Every report the five suites wrote locally still passes it, and each ends with `end_of_record` and a newline.
  - Order: the collector still writes its verdicts before it returns, so a failed download writes ten `false` verdicts and then fails.
  - Tried on the real reports: a contracts part cut in the middle of a record, and one cut inside its last `end_of_record`, each leave `contracts-unit=false` and exit 1 with the job passed; `--download failure` writes ten `false` verdicts and exits 1; an unknown `--download` value is refused.

- **2026-12-17T20:09+11:00, review round 3 (GPT-6.2 Sol, `1e01007ab`).** Every round 1 and round 2 fix was confirmed, and `steps.download.outcome`, the merged layout and `!cancelled()` were read against GitHub's documentation without objection. Two blocking findings and two low ones, three of the four in the class the earlier rounds found:
  1. After a failed download the collector still wrote merged reports, and the `coverage-report` artifact kept them, where `pnpm test:obligations --coverage` and task 4 would read a part cut exactly between two records as a level. Fixed at the source: when the download failed the collector writes no merged report for any level, so nothing downstream has a file to read. The design's meaning of measured is now the collector's verdict.
  2. The withdrawal steps in `add-test-coverage`'s design left the frontend's `coverage` argument in place, and its section on tolerating failing tests still read as current. Both fixed.
  3. Low, deferred to task 8 in the design's risks: `download-artifact@v7` succeeds on a digest mismatch.
  4. Low, fixed: the cut-short check found its marker inside a function's name. It now matches the marker as a whole line, and the case is in the test.

- **2026-12-17T20:10+11:00, the loop.** Three rounds, each finding a further case of one rule: only a whole, passed, downloaded measurement may be read as a level. Round 2 stated and tested the rule for the Coveralls uploads; round 3 showed the merged report was a second reader the rule did not cover. The fix moves the rule to where the merged report is written, so every reader follows it. The remaining cases need a download that fails part-way, on a job that is not a required check. A narrow confirmation pass on this commit's diff follows, not a fourth full round.

- **2026-12-17T20:12+11:00, impact check and adversarial pass on the round 3 fixes (by the author).**
  - Readers of the merged report, by `git grep -n "lcov.info"` over `tooling/` and `.github/`: the Coveralls upload steps, gated on the verdicts; `tooling/test-obligations/coverage-report.cjs`, which skips a level with no file; the collector's suite totals, which take only levels with a report. `run.cjs` passes no download outcome and keeps the default.
  - Siblings: `collect` passes its options to every level, so no level keeps a merged report after a failed download.
  - Tried on the real reports: `--download failure` leaves no `coverage/<suite>/<level>/lcov.info` at all, writes ten `false` verdicts and exits 1; a run with the download succeeded writes all ten again. A report ending in `FN:1,end_of_record` is cut short.

- **2026-12-17T20:16+11:00, confirmation pass (GPT-6.2 Sol, `f41f763b7`), on the round 3 fixes only.** Nothing blocking. Each of the three fixes was found correct and complete, with the merged report's readers checked. One wording note, folded in: the guide now says the gathered artifact may still hold the parts that arrived from a failed download.

- **2026-12-17T20:33+11:00, the first CI run with coverage on (run 50019136069, `62bd15fca`).** Every job passed.
  - The hand-off works: the Coverage job received `success` for all four measuring jobs and both selections, downloaded four part artifacts, and measured all ten levels. Its table matches the local figures: frontend unit 18080 of 20286 lines, contracts 3221 of 3617 over both levels, test-kit 251 of 279, media-decoder 1094 of 1235, intake-server unit 10042 of 34821.

  - Coveralls accepted all ten uploads and closed build 83760264. It reports that no Coveralls user is connected to the repository, so it sends no commit status; the guide already says an admin must claim the repository.

  - Elapsed times with coverage on, and the gates set from them at twice the time, with the enforced minimum of 10 s:

    | Run                                 | Measured | Gate before | Gate now |
    | ----------------------------------- | -------- | ----------- | -------- |
    | `contracts test:unit`               | 44.8 s   | 60          | 90       |
    | `media-decoder test:unit`           | 16.4 s   | 19          | 33       |
    | `test-kit test:unit`                | 1.4 s    | 10          | 10       |
    | `intake-server test:unit`           | 118.9 s  | 130         | 238      |
    | `frontend unit`                     | 12.9 s   | 19          | 26       |
    | `frontend unit-dom`                 | 12.9 s   | 18          | 26       |
    | `frontend policy`                   | 4.7 s    | 10          | 10       |
    | `frontend scripts` (reports only)   | 2.7 s    | 2           | 5        |
    | `frontend component` (reports only) | 258.0 s  | none        | 516      |
    | `frontend feature` (reports only)   | 53.4 s   | none        | 107      |

  - **Departure from task 11.6: the file and test budgets are not changed.** Every file and test outside `allow.json` passed them with coverage on. The closest were a component file at 15.7 s of its scaled 19.4 s and a feature test at 3.8 s of 4.9 s. Twice this run's 95th percentile would loosen the unit budget from 2.6 s to 10.7 s, because the slow files already listed in `allow.json` set that percentile, so the budgets stay as they are. The frontend's reference median also stays: this run's median was 0.711 s against 0.582 s, and the scaling it gives is what absorbs the cost of measuring.

- **2026-12-17T21:02+11:00, the feature tests' budget, corrected (run 50024548068, `1f9aa924f`).** Keeping every file and test budget was wrong for one of them. On the head merged with `main`, `Test / Frontend` passed all its tests and failed its speed report: two feature tests ran over the 4.9 s budget, at 4.99 s and 5.43 s, in files outside `allow.json`. That runner was slower (the frontend's median was 0.827 s against 0.711 s in the first run), and the feature tests' budget does not scale with the run's speed as the file budgets do. The merge from `main` brought only intake-server test changes, so the cause is the cost of measuring, not that merge.
  - The budget is now 9.2 s: twice the 95th percentile of the feature tests' times in the slower of the two measured runs (4.61 s; the first run's was 3.48 s).
  - The unit and component file budgets still stand. In both runs every file over its scaled budget was already in `allow.json`.

- **2026-12-17T21:53+11:00, task 11.7, the run on `main`.** PR-I's own push to `main` (run 50031813383, `c873e3407`) was cancelled by the next merge four minutes later, so its Coverage job never ran: the limit the design already records. The next run on `main` (50032622112, `13278a2dd`) passed. Its Coverage job ran on the push with the frontend not selected: three part artifacts downloaded, `Test / Packages and tooling`, `Intake Tests / Unit` and `Intake Tests / Policy` handed on `success`, the frontend's levels were listed as not run, the eight measured levels were uploaded and Coveralls build 83761827 closed.

### Tasks 3 and 4, PR-C: triggers, the register and written lines

- **2026-12-17T21:53+11:00, task 3.1, what each trigger marks on `main` (`c873e3407`).** The intake server has 655 source files.

  | Trigger                 | Files | How they were checked                                                                                                                                                                                |
  | ----------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | SQL                     | 213   | 111 are `*.repository.ts`. Of the rest, 53 call `.query(` outside a repository; the sample read was all real statements (`GRANT`, `SET LOCAL`, `LISTEN` and `pg_notify`). The others import a helper |
  | Route module            | 13    | `routes.ts` eleven times and `credential-routes.ts` twice. No other file name holds `routes`                                                                                                         |
  | Workflow SDK            | 5     | Five more files import it for a type only, and are not marked                                                                                                                                        |
  | Process or worker       | 12    | Eleven import `node:child_process`; `claude-token-reader.ts` imports `node:worker_threads`                                                                                                           |
  | Transport (`contracts`) | 2     | The register's two files                                                                                                                                                                             |

  For misses, every exported function of `src/db/` was listed with its run-time importers: 43 functions. Every `*.repository.ts` file is marked, `capture/observations.repository.ts` among them.

- **The SQL rule chosen.** A file is marked when it is a repository by name, calls `.query(` as a member call, or binds a query helper by name in a static import from a file under `src/db/`. The helpers are `queryDatabase`, `executeDatabaseQuery` and `transaction`, plus the four the register lists because they run statements of their own around a caller's work: `appendEvent`, `idempotent`, `retainedResponse` and `applyGrantPlan`. They add seven files.
  - The design's row also said "the query builder or `transaction`". No file calls `.transaction(` as a member, and the builder is made in one place, `src/db/database.ts`, and reached only through `queryDatabase`. So the helper import covers both, and the design's row now says so.
  - Not helpers: `database`, `prewarm`, `relax`, `restoreIdleExpiry`, `closeClient`, `discardClient` and `cancelRunningStatement` open, close or cancel connections and run no statement. `storableText`, `inStreamOrder` and `requiredPrivileges` are pure.
  - Not marked, by the rule: a service that takes a client and only calls functions of the `src/db/` repositories, such as `execution/authority.service.ts`. The repository holds the SQL and is marked.
  - The workflow and process triggers read every run-time import, `import()` and `require()` of a literal included. The helper rule reads named static imports only; the limit is in the design.

- **Entry points.** Fourteen main files are registered, each with a functional test that reaches it: thirteen in the intake server and the media decoder's `decoder-main.ts`. `session-worker-main.ts` is reached only by path, from `tests/agents/session-worker.functional.test.ts`. Nine main files that no integration or functional test reaches are not registered and stay on the gap list: `agents/shared-vm/catalog-main.ts`, `credential-main.ts` and `rollback-main.ts`, `dev/fake-main.ts`, `dev/processing-main.ts`, `media/dispatcher-main.ts`, `operations/main.ts`, `migrate-main.ts` and `retained-apply-main.ts`.

- **The first entries of the new kinds.** `--update` wrote 209 `integration-test` and 8 `functional-test` entries, allowed because the comparison's header does not name those kinds. Seventeen integration and four functional obligations are already met by a test beside the file. The 14 entry points left the `unit-test` list, which is now 903. The list holds 1120 entries.
  - `contracts`' two transport files are not on it: the register links both to `client.integration.test.ts`, the loopback test that reaches them through the generated client.

- **Departures from the plan.**
  - The tests of tasks 3 and 4 were written after the code they test, not before it. Each rule was then seen to fail: four of the first new tests failed and found one defect (rule 4 read only the listed files' diff, so lines moved in from another file counted as written), and the three mutation runs below fail the check.
  - `tested-by` also meets a unit obligation, as the design's class section says; task 3's text names only the two new kinds.
  - The Coverage job gains a frozen workspace install on pull requests, because the written-lines checker reads source with the TypeScript parser. It still runs no test. The three written-lines steps are `continue-on-error` until task 7 activates the rule.
  - The diff reader now also reads files Git does not track yet, so a local run sees a new file before it is staged.
  - A register entry that names a file of no package, a transport file that is not a source file, and a file or obligation listed twice are reported. The plan did not list these.

- **Mutation runs (task 3.5), in a scratch clone with this change as its base.** A new `intake-server/src/mutation/routes.ts` with no test: `no-integration-test`, exit 1. A `tested-by` entry pointing `observations.repository.ts` at the unit test `capture/catalogue.test.ts`: `tested-by` ("is not an integration test") and `gap-and-tested-by`, exit 1. Eight `client.query` lines in a new ten-line function in `observations.repository.ts`: `listed-file-grew` ("writes 10 lines"), exit 1; with seven, nine lines and exit 0.

- **2026-12-17T21:55+11:00, scope and bar for PR-C's review.**
  - Scope: trigger detection and its controls; reach by import and by starting; the register and its rules (entry points, `tested-by`, query helpers, transport files); the two new gap kinds, their first entries and rule 4; the written-lines rule, its command and its steps in the Coverage job; the two guides.
  - Non-goals: the core-flow register (task 5); failing a job on either part (tasks 6 and 7); measuring the integration and functional tiers (task 9); writing the tests the gap list names (BI-067).
  - Bar: a finding blocks only when this repository, CI or a planned task hits it. A wrong verdict on a file or a diff shape this repository has, or that a pull request would ordinarily make, blocks. Wording, speed and weak-test findings do not.

- **2026-12-17T21:55+11:00, pre-review impact check and adversarial pass (made by the author, on the working tree before the first commit).**
  - What the change does: reads four triggers from each intake file and a list of transport files; walks import closures and path strings from tests; reads a hand-kept register; enrols two gap kinds; counts written code lines in listed files; joins a diff to unit-level `DA` records; adds three reporting steps and a deeper checkout to the Coverage job.
  - Readers of what changed, by search (`pnpm impact report`, then `grep -rn "test-obligations" .github tooling package.json`): `check.cjs` is run by `package.json` and `lint.yml`; `comparison.cjs`'s `removedRuns` is read by `check.cjs` and now derives from `changedRuns`, with the same result for tracked files and no entry for an untracked one; `imports.cjs`'s `importGraph` gained `closure` and keeps `reaches`; `.github/scripts/test_ci_paths.py` now also asserts that `triggers.cjs`, `written-lines.cjs` and `register.json` select both test jobs; `coverage.test.cjs` asserted that the Coverage job names no event and no `pnpm`, and both assertions were narrowed to what still holds (three event conditions, and only the frozen install).
  - Siblings: the three kinds go through one `packageObligations`, so a rule for one kind cannot miss another. The two commands parse `--comparison` against the same `MODES`.
  - Tried, and found:
    - Two `tested-by` entries for one obligation, or one entry point listed twice with different tests: the later silently replaced the earlier. Now reported.
    - A register entry naming a file of no package (a typo, a backend path), and a transport file that does not exist: read by no package, so never checked. Now reported.
    - `await import('node:child_process')` and `require('node:worker_threads')`: not seen by the first version, which read static imports only. The module triggers now read every run-time import. The same text inside a string, as `claude-token-reader.ts` holds, is not counted.
    - An untracked link to a directory under a package: the new untracked-file read would have thrown. Only regular files are read.
    - Lines moved into a listed file from another file: counted as written by rule 4's first version. It now reads the whole change.
    - A test path holding `..`: refused.
    - A copied function that sorts before a renamed file: the copy takes the removed run and the rename counts as written. Each removed run is matched once, in path order, as the design says; the fixture was wrong and was corrected.
  - Tried, and held: a type-only import of the driver, the SDK or `node:child_process`; `query` as a free function or a property; a route-like name (`subroutes.ts`); a helper of the same name from outside `src/db/`; an integration test that only names a path; a unit test named as an integration `tested-by`; an unmeasured suite beside a failing measured one; a verdict of measured with no report (stops, and exits 0 only with `--report-only`); nine and ten lines either side of rule 4 and of the small-change allowance.
  - Not fixed, recorded in the design's risks: a helper reached through a namespace import or `import()`; a register list that goes stale; a file missing from a measured report.
  - Checks on the working tree: `pnpm test:tooling` 56 of 56 files, 0 failed (before the last trims of unused exports and the path test; the two changed test files were rerun after them: 117 pass, 0 fail); `.github/scripts/test_ci_paths.py` 71 OK (10 skipped); `pnpm test:obligations` exit 0; `pnpm lint:tooling`, `pnpm lint:tests`, `pnpm lint:unused`, `pnpm lint:markdown` and `pnpm format:check` passed.

- **2026-12-17T22:04+11:00, review round 1 (GPT-6.2 Sol, `9a2c2b893`).** The reviewer confirmed the reports' package-relative `SF:` paths and the Coverage job's step id, output names and first-parent checkout by reading. Four blocking findings and two minor, all fixed:
  1. A rename could count unchanged lines as written: a renamed file under three lines went through the move threshold, and a copy that sorts first could take a renamed file's removed lines. Fix: the written-lines diff lets Git pair renames, so only a pair's edits are read.
  2. A test that no project of its package runs could prove an obligation, such as a `.functional.serial.test.ts` file in the media decoder. Fix: integration and functional proof asks which project runs the file, as unit proof already did.
  3. An ordinary module could take the entry-point exemption, and a transport file could be listed outside `contracts`. Fix: an entry point is a `main.ts` or `*-main.ts` file whose functional test names its path in a string other than an import; a transport file is a source file of `contracts`. All fourteen registered entry points already meet this.
  4. Code taken out of a comment counted as moved, so ten activated query lines escaped rule 4. Fix: only code is compared on both sides, in rule 4 and the written-lines rule alike, which is rule 3's source-side rule.
  5. Minor: a local run reads a report left by a failed `pnpm coverage` as measured. The guide and the code now say so.
  6. Minor: a violation under ten lines printed only the 80 percent rule. It now prints the allowance it was held to.

- **2026-12-17T23:17+11:00, impact check and adversarial pass on the round 1 fixes (by the author).**
  - Readers: `changedRuns` pairs renames only when asked; `removedRuns`, which rule 3 reads, still asks for none, and its tests pass unchanged. `writtenCodeLines` moved to `written.cjs` and `check.cjs` imports it. `stringLiterals` has one reader, reach by starting; the gap list is unchanged on the real tree (1120 entries), so no obligation was being met by an import specifier alone.
  - Siblings, by `grep -n "writtenLines(" tooling/test-obligations`: rule 4 and the written-lines command are the two callers, and both get the rename and code-only rules from the one function.
  - Tried: my first regressions for finding 4 uncommented code in place, by deleting only the delimiters. No rule sees that, because the diff adds no line. It is recorded as an accepted limit in the design, and the regressions take the code out of a comment in another place. An entry point whose functional test only imports it: refused, after import specifiers stopped counting as named paths. The main-file check ran after the exemption was granted in my first fix; it now runs before.
  - Checks on the working tree: `pnpm test:tooling` 56 of 56 files, 0 failed; the checker's tests 85 pass, 0 fail; `pnpm test:obligations` exit 0; `pnpm lint:tooling`, `pnpm lint:unused`, `pnpm lint:markdown` and `pnpm format:check` passed.

- **2026-12-17T23:22+11:00, review round 2 (GPT-6.2 Sol, `19abd771c`).** The four round 1 fixes were confirmed, with project ownership checked for all five packages and the main-file pattern against all fourteen entry points. Two blocking findings, each a further case of a round 1 class:
  1. Renames: a renamed file with edits was still judged as a new file, so three uncovered edited lines could fail it alone.
  2. Only code counts: a comment added to the end of an unchanged statement made the line written, in rule 4 and the written-lines rule.
  - Minor: a rename that also uncomments a body hid the body (the same class as 2); `typeof import(…)`, `import x = require(…)` and a parenthesised `import()` argument still read as launch paths; the design's entry row and written-lines definition, and the headline under ten lines, were stale.

- **2026-12-17T23:25+11:00, two rounds found the same two classes, so the design changed and the rules are tested directly.** Told to the owner in the session's report.
  - Rule one, only a change to code is written. The checker no longer diffs file text and then asks which lines hold code. It builds each file's lines of code at the comparison commit and now, with comments, blank lines, imports and re-exports removed, and diffs those. A comment edit therefore changes nothing, and code uncommented in place is written, which removes the limit round 1 recorded. A seeded test adds, removes and changes comments, blank lines and imports across twelve files, half of them renamed, and asserts that nothing is written.
  - Rule two, a rename keeps its file's identity. Git's pairing gives each changed file the path it had; the file is compared with that path's code and is new only when it had none, or when what it replaces was a test file.
  - A module reference is not a launch path: type imports, `import = require` and parenthesised arguments are skipped with the other specifiers.

- **2026-12-17T23:28+11:00, impact check and adversarial pass on the round 2 fixes (by the author).**
  - Readers: `writtenLines` has the same two callers and the same result shape. `changedRuns` is back to tracked files with no rename pairing and has one reader, rule 3's `removedRuns`. `writtenCodeLines` now derives from the code view and keeps its two readers in `check.cjs`; rule 3's tests pass unchanged. The gap list on the real tree is unchanged.
  - Moved: the diff now runs once per changed TypeScript file, over two temporary files that are removed in a `finally`.
  - Tried: a comment at the end of each of twelve statements in a listed file; a comment on an uncovered line; uncommenting in place and across a rename; a renamed file with two edited lines; a test file renamed into a source file; the three module-reference forms as an entry point's only mention. Each is a test.
  - Checks on the working tree: `pnpm test:tooling` 56 of 56 files, 0 failed; the checker's tests 91 pass, 0 fail; `pnpm test:obligations` exit 0; `pnpm lint:tooling`, `pnpm lint:unused`, `pnpm lint:markdown` and `pnpm format:check` passed.

- **2026-12-17T23:43+11:00, review round 3 (GPT-6.2 Sol, `4f2086369`), the last full round.** The round 2 cases were confirmed fixed. The reviewer parsed 2,248 tracked TypeScript files through the code view and checked the line mapping, the status parsing and the diff of empty and unterminated texts. Two blocking findings, each one more case of the same two classes:
  1. Only code counts: a comment between two tokens, as in `load(/* optional */ null)`, changed the line's view, and a `{/* comment */}` among JSX children left its braces as a line of code.
  2. Rename identity: a support file that Git pairs with a new source file kept its identity, so the promoted code was neither new nor written.
  - Minor: a blank row inside a template and a U+2028 between tokens vanished from the view; a tracked link in place of a source file would be read; rule 3 still matched raw text; the headline spoke of one allowance for the change and for each new file.

- **2026-12-17T23:50+11:00, fixes to round 3 (by the author), each at the rule and not the case.**
  - A line's view is its tokens joined by one space, so nothing between tokens can change it; a JSX expression with no expression is skipped; a blank row inside a template is kept. Rule 3 now reads the same view, so it no longer matches raw text.
  - Identity is membership of the source inventory on both sides. Only a source file is read, only a source file's removed code can be the source of a move, and a file paired with anything else is new and written in full.
  - A path that is not a regular file is read as deleted. The headline says each new file is held to the rule for its own lines.
  - Left as an accepted limit in the design: a U+2028 or U+2029 between tokens.
  - Impact check. `codeView` has three readers: `writtenLines`, `writtenCodeLines` and rule 3's `codeOf` and `removalOf`; rule 3's tests pass unchanged and the real gap list is unchanged. `writtenLines` keeps its two callers; both pass package directories, and both already ignored files outside the inventory. The fixtures that sat outside any package moved under `frontend/src`.
  - Tried: a comment between tokens and a comment-only JSX child, added and removed; the seeded test with an inline comment among its edits; a test file and a `tests/support` file each renamed into `src`; a renamed source file with edits.
  - Checks on the working tree: `pnpm test:tooling` 56 of 56 files, 0 failed; the checker's tests 92 pass, 0 fail; `pnpm test:obligations` exit 0; `pnpm lint:tooling`, `pnpm lint:unused`, `pnpm lint:markdown` and `pnpm format:check` passed.

- **2026-12-17T23:52+11:00, confirmation pass on the round 3 fixes (GPT-6.2 Sol, `c3acb3658`), fix diff only.** The inventory rule, the non-regular file rule and the headline were confirmed. Two findings on the code view:
  1. Trimming each token, added in the round 3 fix, hid a rendered space taken out between JSX children on one line.
  2. Rule 3 still took its removed lines from the text diff, so a comment edit on three kept lines made them removed, and a copy of them could carry the gap. This predates the change; it is fixed here because rule 3 now shares the view.
  - Minor, left as accepted limits in the design: a comment that splits one JSX text in two; a link at the comparison replaced by a regular file.

- **2026-12-17T23:56+11:00, fixes to the confirmation pass (by the author).** A token keeps its own spaces, and space between JSX children on one line is a token. Rule 3 finds a listed file's removed code by comparing its code view at the comparison with its code view now, as the written lines are found. Readers: `removalOf` has one caller; `removedRuns` now only says which listed files changed. The comment regression was run against the previous `check.cjs` and failed there. Checks on the working tree: `pnpm test:tooling` 56 of 56 files, 0 failed; the checker's tests 94 pass, 0 fail; `pnpm test:obligations` exit 0 with the gap list unchanged; `pnpm lint:tooling`, `pnpm lint:unused` and `pnpm format:check` passed.

- **2026-12-17T23:59+11:00, final confirmation (GPT-6.2 Sol, `c1d212072`), the two fixes only.** The rule 3 fix was confirmed. The JSX fix held for a space after text and not for a space between two elements, because the token's start skipped it. Fixed by reading JSX text from its full start, with that case added to the regression. Two Low remarks are accepted limits in the design: trailing space in multi-line JSX text, and a listed file replaced by a link to a directory. No further pass was run on this one-line fix; the loop is past its cap, the rule is report-only until task 7, and the checks below ran on it.
  - Checks: `pnpm test:tooling` 56 of 56 files, 0 failed; the checker's tests 94 pass, 0 fail; `pnpm test:obligations` exit 0 with the gap list unchanged; `pnpm lint:tooling`, `pnpm lint:markdown` and `pnpm format:check` passed.

- **2026-12-18T00:30+11:00, task 4.3, the written-lines report on CI.** Run 50059195362 on `919c48566` passed with every test job run, and the Coverage job reported that the change writes no line a measured unit level has a record for, with all five suites measured. Scratch commit `204563b18` appended one exported function that nothing calls to `test-kit/src/cleanup.ts`. In run 50061506184 the Coverage job reported 0 of its 8 recorded lines run, named lines 162-167, 169 and 172, and failed nothing. `Lint / TypeScript` failed on that commit, as an unused export should. The next commit restored the file. The output is in the pull request body.

### PR-D: core flows (task 5)

- **2026-12-18T00:55+11:00, how the register was built.** The forty flows are the design's draft, which the owner had not edited. Three read-only searches mapped each side to existing tests by reading them, and the pull request body lists every mapping with what each leaves unproved. The rule used: a test is named only when one of its cases drives the flow through a route, a command or the UI to its durable result. A test that assembles the app and then calls a service for the flow's own command was left out, which is why `capture-remove-restore` has no server test.
  - Twenty-four sides name no test and went on the gap list: nineteen UI sides and five server sides (`capture-remove-restore`, `processing-rework`, `request-logging`, `vm-setup`, `workflow-status`).
  - `processing-rework` and `request-logging` cross a process and have only integration tests, so their server sides are gaps, not passes.
  - The draft said the Images stage proposes logos. It does not: `match_logo` belongs to Examine and Research. The register and the table say crops.

- **2026-12-18T00:55+11:00, departures from the plan.**
  - The lists are named `retiredFlows` and `specsWithoutFlow`, not `retired`: the register also holds entry points and `tested-by` links, where a bare `retired` would not say what is retired.
  - A process mark is held against the comparison like a side. Without that, clearing the mark would let an integration test stand for a flow that crosses a process.
  - A gap entry for a flow is `flows/<id>` with the kind `server-flow-test` or `ui-flow-test`, so the list, its header rule and stale entries work as they do for files.
  - RED before GREEN held for the register's tests: all eighteen failed before `flows.cjs` existed.

- **2026-12-18T00:59+11:00, PR-D scope, bar and the adversarial pass before review (by the author).**
  - Scope: the register's three flow lists and their shape rules, `flows.cjs`, its place in the check and in `--update`, the gap list's two flow kinds, the first forty flows and their mapping, the guide's "Core flows" section, and the flow rule in the planning schema. Non-goals: writing the missing flow tests; failing a CI job (task 6); judging whether a named test exercises its flow.
  - Bar: report-only tooling. A finding blocks when the check gives a wrong verdict on a register, tree or diff shape this repository has or a pull request would ordinarily make, when it lets a flow, a side or a test requirement be dropped with nothing for a reviewer to read, or when a mapping names a test that plainly does not touch its flow. A mapping that proves part of a flow does not block; it is listed.
  - Tried, each a test unless marked: emptying a side's list (needs a gap entry, which is refused as new); removing a flow, a side and a process mark (refused unless retired); a retired entry for a flow still held, and one replaced by no flow; a gap entry for a side that has its test and for no flow (stale); a unit test, a component test, a feature test as a server test and an integration test as a UI test; a directory or a media-decoder test as a flow test (no kind, so refused; read, not tested); a process flow proved by an integration test alone and with a journey; a UI-only flow marked as crossing a process (found in this pass: the shape allowed it, and now does not); a spec in a flow and in `specsWithoutFlow`; a comparison with no register (nothing to compare, so nothing is refused; read).
  - On the real tree: a scratch spec directory and a flow test renamed to a missing path each failed with exit 1, and the tree was restored from a copy. Removing a flow cannot be shown against `main` until this change is the comparison, so the fixtures carry that case.
  - Known and left: a retired side may name its own flow as its replacement, and a functional test may be swapped for another kind in a flow that crosses no process. Both leave a line in the diff for the reviewer.

- **2026-12-18T01:05+11:00, PR-D review round 1 (GPT-6.2 Sol, `cb97b05d1`).** The reviewer opened the named tests of nine flows across capture, processing, agents, review, apply and operations, and each touches its flow at an entry point. It confirmed the comparison selection and that flow keys stay out of rules 3 and 4. Four blocking findings, all fixed with a test each:
  1. A comparison register that could not be parsed read as empty, so a removed flow passed; and a comparison header without the flow kinds let `--update` write a new gap although the comparison already held flows. Now a faulty comparison register is a violation, and the first flow sides are written only against a comparison that holds no flow.
  2. A flow with a gap for its server side could be marked as crossing a process with nothing to show for it. Now a flow that comes to cross a process names a functional test in that change.
  3. A journey in a subdirectory or named `.test.ts`, which the journeys' runner collects, was refused, and a directory with a test's name passed. The rule now matches the runner's, and a named test must be a file.
  4. A blank reason was accepted, and a list given as `null` read as empty. Text must hold something, and a list that is present must be a list.
  - Minor, fixed: the guide's status line put the flow report under the Coverage job; the templates did not mention a new flow's register entry.

- **2026-12-18T01:09+11:00, impact check and adversarial pass on the round 1 fixes (by the author).**
  - Readers: `isText` is shared by every list, so a path or a helper name of spaces is now refused too; the real register still reads with no errors. `Object.hasOwn` changes only a list written as `null`. The seeding rule's one reader is `allowedAmong`; file kinds keep their rule, and a comparison that predates the register reads as holding no flow. `flowFindings` now gets no comparison when the comparison's register is faulty, and the fault is reported once.
  - Siblings, by `grep -n "existsSync" tooling/test-obligations/flows.cjs`: the spec directory test already asks for a directory; the flow test now asks for a file.
  - Tried: a stale header with flows at the comparison; a process mark gained with and without a functional test and with a gap; a nested journey and a directory named as one; a blank reason in each list; a malformed comparison register. Each is a test.
  - Checks on the working tree: `pnpm test:tooling` 57 of 57 files, 0 failed; the two checker test files 116 pass, 0 fail; `pnpm test:obligations` exit 0; `pnpm test:openspec`, `pnpm lint:tooling`, `pnpm lint:unused`, `pnpm lint:markdown` and `pnpm format:check` passed.

- **2026-12-18T01:20+11:00, PR-D review round 2 (GPT-6.2 Sol, `27ded0d69`).** All six round 1 fixes were confirmed, with the first seeding checked against a first-parent comparison and one that predates the register. One blocking finding, the same class as round 1's first (what the comparison is trusted for): a stale gap line at the comparison, for a side that had its tests, let a change empty that side with the line unchanged. Fixed: a flow side keeps its gap only when the comparison's register held that side with no test.
  - Minor, fixed: a path with `..` in it could name a file outside the journeys' directory, and a link counted as a test, so a flow test is now a plain path to a regular file; a list this checker does not know in the comparison's register stopped the flow comparison, and no longer does; task 5's acceptance text said the static job fails, which it does from task 6.

- **2026-12-18T01:24+11:00, impact check and adversarial pass on the round 2 fixes (by the author).**
  - The shared rule for the comparison, now in one place in `survey`: its register is used only when its flow lists read cleanly, a gap is inherited only for what that register shows was unproved, and first entries are written only when it held no flow.
  - Readers: `wasHeld` replaces the bare key test in `allowedAmong`, its only reader; file kinds are unchanged. `flowFindings` is called a second time on the comparison's register to list its unproved sides; it reads the current tree for test files, which the unmet list does not depend on.
  - The older fixture that briefly expected a `comparison-register` line is back to its first form, since an unknown list no longer faults the comparison.
  - Tried: a stale comparison gap for a proved side, then emptied (refused); a `..` path; a comparison register with an unknown list and a removed flow (reported). Each is a test.
  - Checks on the working tree: `pnpm test:tooling` 57 of 57 files, 0 failed; the two checker test files 119 pass, 0 fail; `pnpm test:obligations` exit 0; `pnpm lint:tooling`, `pnpm lint:unused`, `pnpm lint:markdown` and `pnpm format:check` passed.

- **2026-12-18T01:27+11:00, PR-D review round 3 (GPT-6.2 Sol, `407438310`), the last full round.** The round 2 fixes were confirmed. One finding marked blocking, a leftover of round 2's path finding: a test path through a linked directory still counted, although the journeys' runner skips a linked directory. By this change's bar it is a rare shape, but the fix is one comparison, so it is fixed with a test: a flow test is a regular file reached through real directories. One Low finding, fixed: the comparison ignored unknown lists by matching the message's text, and now the register reader returns its real faults apart from the lists it does not know.

- **2026-12-18T01:31+11:00, impact check and adversarial pass on the round 3 fixes (by the author).**
  - Readers: `parseRegister` and `readRegister` return a new `faults` list beside `errors`, which is unchanged; its one reader is the comparison in `survey`. `isFile` takes the root and the path, and its one caller is `testProblems`.
  - Tried: a file under a linked directory (refused, a test); a checkout whose own root is reached through a link, which the comparison allows for by resolving the root too (the test fixtures live under a linked temporary directory on macOS, and pass).
  - Checks on the working tree: `pnpm test:tooling` 57 of 57 files, 0 failed; the two checker test files 120 pass, 0 fail; `pnpm test:obligations` exit 0; `pnpm lint:tooling`, `pnpm lint:unused` and `pnpm format:check` passed.
  - The loop is capped at three rounds. Rounds 1 to 3 each found one more case of what the comparison is trusted for or of what counts as a test file, and each rule is now stated once in the code. A narrow confirmation pass on this fix follows; no further full round.

- **2026-12-18T01:33+11:00, PR-D confirmation pass (GPT-6.2 Sol, `405f4b522`, the round 3 fix diff only).** Both fixes confirmed, 0 blocking findings. All 93 registered test paths pass the real-path check on macOS. One weak-test note, not acted on: no regression holds a known list's fault whose text ends like the unknown-list message.

### PR-E: the static job fails (task 6)

- **2026-12-18T01:59+11:00, task 6.1: the rule set on every open pull request.** Each head was merged with `main` at `ec4cf46cc` in a scratch clone, and `pnpm test:obligations --comparison first-parent` run on the merge.

  | Pull request | Head        | Draft | Result                     |
  | ------------ | ----------- | ----- | -------------------------- |
  | #1014        | `85ea28c4e` | yes   | No violation               |
  | #1009        | `97957d44d` | yes   | No violation               |
  | #989         | `72264fca1` | yes   | Does not merge with `main` |
  | #886         | `43b5ff716` | no    | Does not merge with `main` |
  | #822         | `f77c7c96f` | yes   | Does not merge with `main` |
  | #576         | `85aa04a69` | yes   | Does not merge with `main` |

  - A pull request that conflicts with `main` cannot merge as it stands, so nothing can land from it unchecked: once its owner merges `main`, the job runs on the result.
  - The four sessions with live work were told the date, the rules and each pull request's result: the owners of #1014 and #1009, the folder-grouping session and the query-organisation session. The sessions behind #886, #822 and #576 are offline, so the pull request body carries their result for the owner.
  - The date given: no earlier than Tuesday 2026-12-22, two working days on, and only with the owner's approval.

- **2026-12-18T02:00+11:00, tasks 6.2 and 6.3.** RED: the workflow test asked for the step without `--report-only` and failed on the old step. GREEN: the step runs `pnpm test:obligations --comparison first-parent --summary-file`, so the checker's exit code is the job's. The test also refuses `continue-on-error` and `|| true` in the job. The guide's status line says the job fails and is required, which holds once task 6.5 is done; this pull request does not merge before it.

- **2026-12-18T02:03+11:00, PR-E scope, bar and the adversarial pass before review (by the author).**
  - Scope: the job's step, its workflow test, the guide's status line. Non-goals: any rule change; the Coverage job (task 7). The required-checks change is task 6.5 and waits for the owner.
  - Bar: a finding blocks when the job would fail a pull request or `main` that breaks no rule, pass one that breaks a rule, or leave a pull request with no result once the check is required.
  - Tried: the check on `main`'s tip against its first parent, as the push to `main` runs it (exit 0); a source file that does not parse, which now fails the job through the existing "could not finish" path (already a test for the non-report run); a job-level `continue-on-error` or `|| true` (refused by the workflow test); a draft and a spec-only pull request (the job has no condition, which the same test holds).
  - Known and left: the required checks do not ask for an up-to-date branch, as the task's risks say.

- **2026-12-18T02:09+11:00, task 6.4: the failure proved on CI.** The scratch commit `4faf4111a` added `intake-server/src/scratch/untested.ts`, a function with no test. On the draft pull request, run 50083765290, `Lint / Test obligations` failed with `no-unit-test  intake-server/src/scratch/untested.ts  no unit test beside it. Add untested.test.ts beside it, importing it`, and exit code 1. `Lint / TypeScript` failed too, on the unused export, as a scratch file would. The next commit removes the file.

- **2026-12-18T02:11+11:00, PR-E review round 1 (GPT-6.2 Sol, `14823b55d`).** The reviewer confirmed that drafts, spec-only pull requests and fork runs reach the job and that the depth-two checkout gives the merge commit's first parent. Three findings marked blocking, each about the rollout and not the step:
  1. A green result from the reporting job satisfies the required check, which keeps its name. This is the plan's known risk ("a merge on a result from before a rule"). Decision: keep the name, and tighten task 6.5 so the survey, the required-checks change and the merge happen in one sitting. Not blocking: the window is minutes, and the survey is the guard the owner approved.
  2. The CI workflow cancels a run on `main` when the next push arrives, so the signal on `main` after such a merge can be lost. True, and it takes two coincidences. Closing it means running every push to `main` to the end, heavy tiers included, which is the owner's call. Recorded in `design.md`'s risks and the pull request body, and put to the owner with the approval for 6.5.
  3. A head with `[skip ci]`, or a cancelled run with no successor, would leave a pull request waiting on the check. Fixed in the plan: task 6.5 checks for a completed result on every pull request that can merge.
  - Minor, fixed: `README.md` still said the job only reports; the workflow test did not hold the caller, and now holds that `ci.yml` calls `lint.yml` with no condition.

- **2026-12-18T02:12+11:00, impact check on the round 1 fixes (by the author).** The fixes are text and one test. Readers of the README's list of required checks: by `git grep -l "Lint / TypeScript"`, the README, this change's notes and an archived change, which is left as it was. The new assertion reads `ci.yml`'s `lint` job, which has `needs: changes` and no `if`; a condition added there would now fail the tooling suite, which is the point. Tried: nothing new to break in the step itself.

- **2026-12-18T02:16+11:00, PR-E review round 2 (GPT-6.2 Sol, `49f3c4db5`).** All five round 1 items confirmed, and the reviewer accepted the kept check name and the cancelled run on `main` as recorded limits, the second pending the owner. One finding marked blocking, in the plan's text only: for a head that moved, task 6.5 repeated the local survey but not the check for a completed result. Fixed in the step's text, with the task's risk line now saying the run on `main` can be cancelled. No code changed after the reviewed commit, so no further round; the pull request stays a draft until task 6.5.

- **2026-12-18T12:08+11:00, the owner's approval for task 6.5.** The owner approved adding `Lint / Test obligations` to the required checks on `main` and merging this pull request on or after Tuesday 2026-12-22. The check keeps its name. The run on `main` that a later push cancels stays as it is, and is filed as a Low known issue when this pull request merges. The steps of 6.5 are still to do on the day. `main` was merged in at `2475477e9`, which holds PR-F; the two conflicts were this file, where both sections are kept, and the status line in `TESTING.md`, which now carries both jobs' new state.

- **2026-12-18T13:50+11:00, task 6.5: the required check, a change to the plan.** The owner waived the two working days' notice in task 6's prerequisites and approved the step for today, since the job already runs on `main`. The sessions told of 2026-12-22 were told of the new date.
  - Survey repeated with `main` at `2475477e9`: #1032 (`352b3b87b`) and #1009 (`97957d44d`) merge and have no violation, and each has a successful `Lint / Test obligations` result on that head. #989 (`72264fca1`), #886 (`43b5ff716`), #822 (`f77c7c96f`) and #576 (`85aa04a69`) still do not merge with `main`, so none can merge on an old result. #1014 has merged.
  - `Lint / Test obligations` was added to the required checks of ruleset 26298509, "Require CI checks to pass". Read back: active, 15 required checks, the new one among them, and its name, target, conditions and bypass list unchanged. The job on `main` still only reports until this pull request merges, so the check passes on every pull request in between.
  - Task 6.5 stays unticked here because its merge has not happened when this is written. The next pull request of the change ticks it and records the merge.

- **2026-12-30T14:04+11:00, PR-E merged.** [#1016](https://github.com/MitchReyno/InvenTree-Importer/pull/1016) merged on 2026-12-18T14:09+11:00 as `1ce7ffeed`. Read back on 2026-12-30: the live rules for `main` require `Lint / Test obligations`. Task 6.5 is ticked.

### PR-F: the Coverage job fails on a violation (task 7)

- **2026-12-18T02:20+11:00, tasks 7.1, 7.2 and 7.4.**
  - RED: the collector's test for the opening note and the workflow test for the step both failed. The command's test for a measured suite beside an unmeasured one, and for no measured suite, passed as written: task 4 had already built that behaviour, so the test only pins it.
  - GREEN: the collector's summary opens with one line naming each unit level that was not measured and why. The written-lines step and its install lose `continue-on-error`, and the step loses `--report-only`. The checker itself did not change.
  - Departure: the plan says the job fails "only when the checker ran and reported a violation". It also fails when the checker could not run: the install failed, a report said to be measured is missing, or the comparison commit cannot be read. A checker that crashed and passed would switch the rule off without a sign, which matters more once the job is required. The job is not required yet, so a rerun clears an install failure.
  - Two more reasons join the plan's three in the note: a level whose job passed and left no report, and one whose selected job has no result. The job already fails on both; the note says which level.

- **2026-12-18T02:23+11:00, PR-F scope, bar and the adversarial pass before review (by the author).**
  - Scope: the collector's opening note, the Coverage job's written-lines step and its install, the guide's text. Non-goals: the rule itself; making the job required (task 8); whether a passed job with no report keeps failing the job (task 8).
  - Bar: the job is not required. A finding blocks when the job would fail a pull request that breaks no rule in an ordinary run, pass a violation in a measured level, or misname why a level was not measured.
  - Tried: the gather step failing before or after it writes its outputs (empty or `false` verdicts, so the checker judges nothing and the gather step's failure stands); a download that failed (every verdict false); a failed written-lines step followed by the Coveralls and artifact steps (each has `!cancelled()`, so they still run); a push to `main` (the three steps are skipped by their condition); a suite the paths did not select (named in the note, left out by the checker); the note when every unit level was measured (absent, a test).
  - Known and left: the note names an unselected suite on every pull request that touches only one group, which is most of them. It is one line.

- **2026-12-18T02:26+11:00, PR-F review round 1 (GPT-6.2 Sol, `fe98b3aae`).** The reviewer traced each way the job reaches the written-lines step and found the job's result right in every one. Two blocking findings, both about the note's reasons, fixed with tests:
  1. After a failed download every level is withheld, and the note said a passing level "left no report". It now says the reports were not all downloaded, and a level with several parts names the ones that left nothing.
  2. A job can fail outside its tests (a build, a typecheck, a later step), and the note said "its tests failed". It now says "its job failed", as the task does.
  - Minor, fixed: the guide said the job passes when no level was measured, which other failures can override; the workflow's comment on the job; the workflow test now holds that the setup and install steps exist, in order.

- **2026-12-18T02:26+11:00, impact check on the round 1 fixes (by the author).** `renderSummary` takes the download's outcome as a third argument with a default; its callers are the collector's `main`, which passes it, and `pnpm coverage` in `run.cjs`, which downloads nothing and keeps the default. Sibling text: the table's own "No report from" line below it is unchanged and still names parts. Tried: a passed level with every part and a failed download; a passed level missing one part of several; a passed level missing its only part.

- **2026-12-18T02:32+11:00, PR-F review round 2 (GPT-6.2 Sol, `82e70fe1e`).** All five round 1 fixes confirmed. One blocking finding, the same class as round 1's first (a missing report told apart from one that was not read): after a failed download the line below the table, and the table's row, still said "no report" for a level whose parts all arrived. That wording predates this change, and the note now beside it made the two disagree. Fixed with a test: such a level's row says "not read" and it is not in the "No report from" line.
  - Weak test, left: no test runs the collector's `main`, which reads the repository's own `coverage/`, so nothing holds that it hands the download's outcome to the summary. It is one argument on one line.

- **2026-12-18T02:32+11:00, impact check on the round 2 fix (by the author).** The shared rule, now in one predicate (`isWithheld`) used by the row and the footer: a level is missing a report only when a part did not arrive. The opening note already followed it. `exitCode` is unchanged and still fails the job after a failed download. Checked the three places that speak of a level with no totals: the note, the row and the footer. Checks: the two test files 133 pass, 0 fail.

- **2026-12-18T02:36+11:00, PR-F confirmation pass (GPT-6.2 Sol, `323aaa952`, the round 2 fix diff only).** Confirmed, no findings.

- **2026-12-18T02:53+11:00, task 7.3, the failing case on CI.** With the pull request ready, run 50090917031 on the scratch commit `10400a5e7` (an untested function added to `test-kit/src/cleanup.ts`): the Coverage job failed with `written-lines  (pull request)  unit tests run 0 of the 6 lines this change writes (0.0%); under 10 lines, at most 2 may be left. Not run: test-kit/src/cleanup.ts 161-164, 166, 169` and exit code 1. Every test job passed, and `Lint / TypeScript` failed on the unused export, as a scratch function would.

- **2026-12-18T03:09+11:00, task 7.3, the unmeasured case on CI.** Run 50094348946 on the scratch commit `abc33e97a` (the function gone, a unit test in `test-kit` that fails on purpose): `Test / Packages and tooling` failed, and the Coverage job passed. Its summary opened with `Unit level not measured, so the written-lines rule leaves it out: frontend (its job failed), contracts (its job failed), test-kit (its job failed), media-decoder (its job failed).` and the rule reported `this change writes no line that a measured unit level has a record for`.
  - `Test / Frontend` failed in the same run with every test passing: its speed report step exited 1, the slow-runner case of known issue #671. The note's "its job failed" was the right wording for it, which is the case review round 1 raised.
  - Not shown on CI: a violation in one suite beside an unmeasured other. The command's test holds it on a fixture; a CI proof would need a third full run with two scratch edits.
  - The next commit removes the scratch test. `test-kit/src/cleanup.ts` was restored from a copy and matches `main`.

## Open items

- The drafted core-flow list in the design is for the owner to edit before task 5.

- Rule 4 starts to apply to other branches once PR-C merges: a branch that writes ten or more lines in a file listed for an integration or functional test is reported by `Lint / Test obligations`, which has failed on a violation since task 6.3.

- `add-test-coverage` task 4 merged in #1035, so task 9 is delivered here and does not move to BI-067.

- Holding old code's coverage, and making the integration-level measures bind, are BI-067's.

- [#962](https://github.com/MitchReyno/InvenTree-Importer/issues/962): coverage leaves out source a test runs only in a child process, which is why functional tests are held by the flow register and not measured by default.

- [#1657](https://github.com/MitchReyno/InvenTree-Importer/issues/1657): a rerun can gather an earlier attempt's coverage reports, and a coverage download that reports success is trusted (design, "Risks and open decisions"). Introduced by this change, in #995.

- No Coveralls build for a push to `main` that selects neither suite group, or whose run a later push cancelled (design, "Risks and open decisions"). No owner planned.
